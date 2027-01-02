import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { servedCatalog } from '@gyblos/buyer/known-routes';
import type { KnownAnswers } from '@gyblos/buyer/known-sellers';
import type { ModelRoute } from '@gyblos/buyer/model-routes';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { publishRecord } from '@gyblos/discovery-http';
import {
  createDiscoveryIndex,
  type ResponseCache,
} from '@gyblos/discovery-index/app';
import { PUBLISH_MODES } from '@gyblos/discovery-index/constants';
import { createMemoryStorage } from '@gyblos/discovery-index/storage';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';
import {
  ENGINE_DONE_REASONS,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN } from './buyer-http-auth';
import { selectionFixture } from './buyer-selection';
import { allLimiters, indexNode, memoryCache } from './discovery-index-fixture';

export const GAP_MS = 400;
const CACHE_MS = 10_000;
const BASE = 'https://index.test/v1';

function expiringCache(): ResponseCache {
  const { cache } = memoryCache();
  const kept = new Map<string, number>();
  return {
    match: async (key) =>
      (kept.get(key) ?? 0) > Date.now() ? cache.match(key) : undefined,
    async put(key, response) {
      kept.set(key, Date.now() + CACHE_MS);
      await cache.put(key, response);
    },
  };
}

export async function gapIndex(t: TestContext) {
  const nodes = new Set<string>();
  const app = createDiscoveryIndex({
    storage: createMemoryStorage(),
    now: Date.now,
    limiters: allLimiters(),
    cache: expiringCache(),
    publishers: { mode: PUBLISH_MODES.ALLOWLIST, nodeIds: nodes },
  });
  const reads: string[] = [];
  let served = async (_read: string) => {};
  let down = false;
  const original = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(BASE)) return original(input, init);
      const answer = await app.request(new Request(url, init));
      if ((init?.method ?? 'GET') !== 'GET') return answer;
      const { pathname, searchParams } = new URL(url);
      const model = searchParams.get('model');
      const read = model
        ? `${model}?${searchParams.get('limit')}`
        : pathname.slice('/v1'.length);
      reads.push(read);
      if (down) throw new Error('synthetic index failure');
      await served(read);
      return answer;
    },
  );
  function seller(
    modelId: string,
    atomic: string,
    quantization: string | null = null,
  ) {
    const node = indexNode();
    nodes.add(node.nodeId);
    let sequence = 0;
    let listed: ReturnType<typeof node.sign> | undefined;
    const send = (record: ReturnType<typeof node.sign>) =>
      publishRecord({ baseUrl: BASE, record, fetch: globalThis.fetch });
    async function catalog() {
      if (listed)
        await send(
          await node.withdrawal(++sequence, listed, {
            issuedAt: listed.record.issuedAt,
          }),
        );
      const draft = node.catalog(++sequence, {
        models: [modelId],
        issuedAt: Date.now(),
        network: DEVNET,
        asset: DEVNET_USDC,
      }).record;
      assert.equal(draft.kind, PUBLIC_RECORD_KINDS.CATALOG);
      const signed = node.sign({
        ...draft,
        models: draft.models.map((model) => ({
          ...model,
          quantization,
          pricing: {
            ...model.pricing,
            inputAtomicPerMtok: atomic,
            outputAtomicPerMtok: atomic,
          },
        })),
      });
      await send(signed);
      listed = signed;
      return async () =>
        send(await node.presence(++sequence, signed, { issuedAt: Date.now() }));
    }
    return {
      list: async () => void (await (await catalog())()),
      async renew(gapMs = GAP_MS) {
        const presence = await catalog();
        const returned = delay(gapMs).then(presence);
        t.after(() => returned);
      },
    };
  }
  return {
    reads,
    seller,
    onRead(next: typeof served) {
      served = next;
    },
    fail() {
      down = true;
    },
  };
}

export async function gapBuyer(
  t: TestContext,
  known?: KnownAnswers,
  models?: ModelRoute[],
) {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const config = parseBuyerSelectionConfig({
    ...host.config,
    catalogModels: true,
    discovery: { baseUrl: BASE },
  });
  assert.notEqual(config.request.maxAtomic, '0');
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: { network: DEVNET, mint: DEVNET_USDC, payer: '2'.repeat(32) },
  });
  t.after(() => keys.close());
  const answered: string[] = [];
  const server = await startFreeBuyerHttp(
    async (_input, _signal, _progress, model, permission) => {
      await permission?.reserve({
        maxAtomic: '0',
        requestId: 'synthetic',
        requestDigest: 'a'.repeat(64),
        sellerNodeId: 'b'.repeat(64),
      });
      await permission?.complete('0', BUYER_KEY_CHARGE.SETTLED);
      answered.push(model?.selection.modelId ?? '');
      return {
        text: 'ok',
        usage: { inputTokens: 3, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: config.request.selection,
      maxTokens: 64,
      paidAuto: true,
      ...servedCatalog({ ...config, models, sellers: [] }, undefined, known),
    },
    { port: 0, token: OPERATOR_TOKEN, apiKeys: keys },
  );
  t.after(() => server.close());
  return {
    answered,
    freeKey: async () => (await keys.create('Free', '0')).secret,
    async ask(model: string, token = OPERATOR_TOKEN, models?: string[]) {
      const started = performance.now();
      const response = await fetch(server.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          model,
          models,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      const body: { error?: { message: string } } = await response.json();
      return {
        status: response.status,
        message: body.error?.message,
        ms: performance.now() - started,
      };
    },
  };
}
