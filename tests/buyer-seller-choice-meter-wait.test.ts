import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { createControlQuote } from '@gyblos/core/control-quotes';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';

import { batchDeferred } from './support/batch-deferred';
import { controlFixture } from './support/control-fixture';

interface Probe {
  select(excluded: ReadonlySet<string>): Promise<unknown>;
  paid(name: string, sending?: () => void): Promise<unknown>;
}

function mockSelectionOnly() {
  const ports = import.meta.resolve('@gyblos/buyer/session-startup-ports');
  const target = ports.replace(
    'session-startup-ports.ts',
    'session-startup.ts',
  );
  const source = `export * from ${JSON.stringify(ports)};
    const probe=()=>globalThis.sellerChoiceMeterProbe;
    export function sessionSelection(){return (excluded)=>probe().select(excluded)}
    export function sessionPorts(args){return {
      select:args.select,
      free:async()=>{throw new Error('priced quotes only')},
      paid:(winner,signal,sending)=>probe().paid(String(args.input.messages[0].content),sending),
    }}`;
  registerHooks({
    resolve(name, context, next) {
      const mocked =
        context.parentURL === target && name === './session-startup-ports'
          ? source
          : undefined;
      return mocked
        ? {
            url: 'data:text/javascript,' + encodeURIComponent(mocked),
            shortCircuit: true,
          }
        : next(name, context);
    },
  });
}

void test('a listing that expires during tokenizer preparation is requoted instead of refused', async (t) => {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-choice-meter-wait-'));
  process.env.GYBLOS_HOME = home;
  await mkdir(join(home, 'buyer'), { recursive: true, mode: 0o700 });
  let closeRuntime: (() => Promise<void>) | undefined;
  t.after(async () => {
    await closeRuntime?.();
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  mockSelectionOnly();
  const { quoteBuyerExecution } = await import('@gyblos/buyer/quote-startup');
  const source = await controlFixture();
  source.request.params.maxAtomic = '100';
  const quote = await createControlQuote(
    source.request,
    source.context,
    source.ownerSigner,
  );
  const nodeId = quote.offer.nodeId;
  let now = quote.offer.issuedAt;
  t.mock.method(Date, 'now', () => now);
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  const loads: string[] = [];
  let selections = 0;
  const meter: ChatTokenizer = {
    input: () => 1,
    chat: () => 1,
    output: () => 1,
    count: () => 1,
  };
  const probe: Probe = {
    select: async () => {
      selections++;
      return { nodeId, quote };
    },
    paid: async (name, sending) => {
      sending?.();
      return {
        text: name,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
  };
  Object.assign(globalThis, { sellerChoiceMeterProbe: probe });
  const runtime = await quoteBuyerExecution({
    meter: async (modelId) => {
      loads.push(modelId);
      started.resolve();
      await release.promise;
      return meter;
    },
    pool: async () => {
      throw new Error('unexpected pool backend');
    },
  })({
    prepared: {
      stats: {},
      config: {
        request: {
          ...source.request.params,
          lowestReasoning: null,
          minimumBadge: SELLER_BADGES.DECLARED_USAGE,
          retention: [source.catalog.dataPolicy.retention],
          priceCeilings: {
            inputAtomicPerMtok: '9000000',
            outputAtomicPerMtok: '9000000',
          },
        },
        sellers: [],
        session: {
          depositAtomic: '100',
          lifetimeMs: 600000,
          withdrawDelaySeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
        },
      },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: quote.offer.buyer,
      mint: quote.offer.mint,
      rpcUrl: 'http://127.0.0.1:1',
    },
    dependencies: {},
    endpoint: { id: () => ({ toString: () => quote.offer.buyerNodeId }) },
    relayOnly: false,
  } as unknown as Parameters<BuyerExecutionFactory>[0]);
  closeRuntime = () => runtime.close();
  const selection = source.request.params.selection;
  const sellerChoice: BuyerSellerChoice = {
    ...selection,
    owner: quote.offer.owner,
    nodeId,
    contextTokens: 2048,
    inputAtomicPerMtok: quote.offer.prices.inputAtomicPerMtok,
    outputAtomicPerMtok: quote.offer.prices.outputAtomicPerMtok,
    expiresAt: now + 1000,
  };
  const pending = runtime.execute(
    {
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'chosen' }],
      maxTokens: 10,
    },
    AbortSignal.timeout(10_000),
    undefined,
    { selection, maxTokens: 10, sellerChoice },
  );
  try {
    await started.promise;
    now += 35000;
    release.resolve();
    const result = await pending;
    assert.equal(result.text, 'chosen');
    assert.equal(selections, 1);
    assert.deepEqual(loads, [sellerChoice.modelId]);
  } finally {
    release.resolve();
    await pending.catch(() => undefined);
  }
});
