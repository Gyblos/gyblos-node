import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { pinnedRefusals } from '@gyblos/buyer/pinned-refusal';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import type { KnownSeller } from '@gyblos/core/seller-selection';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { PINNED_TEXTS } from './support/cli-e2e-refusals';
import {
  MODEL,
  nodeId,
  NOW,
  request,
  seller,
} from './support/seller-selection-fixture';

const NODE = nodeId(1);
const OPEN = {
  baseUrl: 'http://127.0.0.1:9',
  maxPages: 1,
  open: true as const,
};
const PAID = { ...OPEN, paidAuto: true as const };
const CONFIGURED = {
  owner: 'Owner1',
  nodeId: NODE,
  relayUrl: 'http://127.0.0.1:9',
  directAddresses: [],
};
const TIMEOUT = {
  nodeId: NODE,
  phase: SELLER_FAILURE_PHASES.TIMEOUT,
  code: ERROR_DIAGNOSTICS.TIMEOUT,
};

const emptyIndex = async (input: string | URL | Request) => {
  const url = input instanceof Request ? input.url : String(input);
  return Response.json(
    url.includes('model=')
      ? { sellers: [], next: null, generatedAt: NOW }
      : { models: [], generatedAt: NOW },
  );
};

void test('pinned refusal diagnostics only compare sellers on the configured HTTPS transport', async () => {
  const requests: URL[] = [];
  const target = refusing(
    { discovery: { ...PAID, transport: 'https' } },
    NODE,
    async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url);
      return url.pathname.endsWith('/models')
        ? Response.json({ models: [], transport: 'https', generatedAt: NOW })
        : discoveryPage();
    },
  );
  const discoveryPage = () =>
    Response.json({ sellers: [], next: null, generatedAt: NOW });
  await target.ask(() => undefined);
  assert.equal(requests.length, 2);
  assert.ok(
    requests.every((url) => url.searchParams.get('transport') === 'https'),
  );
});

function refusing(
  overrides: Partial<BuyerSelectionConfig> = {},
  chosen: string | undefined = NODE,
  fetch: typeof globalThis.fetch = emptyIndex,
) {
  const config: BuyerSelectionConfig = {
    request: request(),
    sellers: [],
    discovery: PAID,
    pinnedNodeId: NODE,
    ...overrides,
  };
  const refusals = pinnedRefusals(
    { config, stats: { rows: new Set() } },
    { pinnedNodeId: chosen },
    fetch,
    () => NOW,
  );
  const { onSellerFailure } = refusals.options;
  type Model = Parameters<ReturnType<typeof refusals.explained>>[3];
  return {
    onSellerFailure,
    ask: async (
      during: () => unknown,
      pinned?: KnownSeller,
      model?: Model,
      signal = new AbortController().signal,
    ) => {
      const failure: unknown = await refusals
        .explained(async () => {
          await during();
          throw new FreeSelectionFailure({
            ok: false,
            code: SELLER_SELECTION_CODES.PINNED_REJECTED,
            ...(pinned && { pinned }),
          });
        })({ messages: [], maxTokens: 100 }, signal, undefined, model)
        .catch((error: unknown) => error);
      assert.ok(failure instanceof FreeSelectionFailure);
      return failure.detail;
    },
  };
}

void test('a failure of an earlier question never explains a later one', async () => {
  const { ask, onSellerFailure } = refusing();
  onSellerFailure(TIMEOUT);
  assert.equal(await ask(() => undefined), PINNED_TEXTS.unknown);
  assert.equal(await ask(() => onSellerFailure(TIMEOUT)), PINNED_TEXTS.offline);
  assert.equal(await ask(() => undefined), PINNED_TEXTS.unknown);
});

void test('two questions at once keep their own reasons', async () => {
  const { ask, onSellerFailure } = refusing();
  let failed = () => {};
  const failure = new Promise<void>((resolve) => (failed = resolve));
  const first = ask(() => {
    onSellerFailure(TIMEOUT);
    failed();
  });
  assert.equal(await ask(() => failure), PINNED_TEXTS.unknown);
  assert.equal(await first, PINNED_TEXTS.offline);
});

void test('a seller that answered with a refusal is never called offline', async () => {
  const { ask, onSellerFailure } = refusing();
  for (const code of [
    CONTROL_CODES.BUSY,
    CONTROL_CODES.LIMIT,
    CONTROL_CODES.INTERNAL,
    CONTROL_CODES.VERSION,
    CONTROL_CODES.STALE,
  ])
    assert.equal(
      await ask(() =>
        onSellerFailure({
          nodeId: NODE,
          phase: SELLER_FAILURE_PHASES.CONNECT,
          code,
        }),
      ),
      undefined,
      code,
    );
});

void test('a configured seller missing from the index is offline, not unknown', async () => {
  const { ask } = refusing({ sellers: [CONFIGURED] });
  assert.equal(await ask(() => undefined), PINNED_TEXTS.offline);
});

void test('no text names a command that this buyer refuses or that does not help', async () => {
  const costly = seller(1, { input: '101' });
  const none = () => undefined;
  const price = async (
    overrides: Partial<BuyerSelectionConfig>,
    chosen?: string,
  ) => refusing(overrides, chosen).ask(none, costly);
  assert.equal(await price({}), PINNED_TEXTS.price);
  assert.equal(await price({ filePinned: true }), PINNED_TEXTS.configuredPrice);
  assert.equal(
    await price({
      filePinned: true,
      discovery: OPEN,
    }),
    undefined,
  );
  const other = seller(1, { modelId: 'other-model' });
  assert.equal(await refusing().ask(none, other), PINNED_TEXTS.model);
  assert.equal(
    await refusing({ sellers: [CONFIGURED] }).ask(none, other),
    undefined,
  );
  const freeOnly = {
    selection: MODEL,
    maxTokens: 100,
    freeOnly: true as const,
  };
  assert.equal(await refusing().ask(none, costly, freeOnly), undefined);
});

void test('leaving the question ends the index lookup at once', async () => {
  const caller = new AbortController();
  const hanging = async (_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () =>
        reject(new Error('aborted')),
      ),
    );
  const { ask } = refusing({}, NODE, hanging);
  const started = performance.now();
  setTimeout(() => caller.abort(), 50);
  assert.equal(
    await ask(() => undefined, undefined, undefined, caller.signal),
    undefined,
  );
  assert.ok(performance.now() - started < 1_500);
});
