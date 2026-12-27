import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  BROKEN_JSON_SELLER,
  createBrokenJsonSellers,
} from '@gyblos/buyer/broken-json-sellers';
import { freeBuyerDependencies } from '@gyblos/buyer/free-selection';
import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { rememberedFor } from '@gyblos/buyer/selection-cache';
import type { PreparedBuyerSelection } from '@gyblos/buyer/selection-runtime';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { executePaidSession } from '@gyblos/buyer/session-startup-ports';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { createSellerFreeExecution } from '@gyblos/node/free-execution';
import { sessionApproval } from '@gyblos/node/session-accounting';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION,
  P2P_ROLES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { buildFreeExecutionRequest } from '@gyblos/protocol/free-execution';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';
import type { ResponseFormat } from '@gyblos/protocol/request-options';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { freeSellerFixture, freeSellerSignal } from './support/free-seller';
import { endpoint } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

const { STOP, LENGTH } = ENGINE_DONE_REASONS;
const OBJECT: ResponseFormat = { type: REQUEST_OPTIONS.JSON_OBJECT };
const SCHEMA: ResponseFormat = {
  type: REQUEST_OPTIONS.JSON_SCHEMA,
  name: 'person',
  schema: '{"type":"object"}',
};
const JSON_INPUT = { options: { response_format: OBJECT } };
const answer = (text: string, finishReason: typeof STOP | typeof LENGTH) => ({
  text,
  finishReason,
  usage: { inputTokens: 1, outputTokens: 1 },
});

function remembering() {
  let at = 1000;
  const sellers = createBrokenJsonSellers(() => at);
  return { sellers, after: (ms: number) => (at += ms) };
}

void test('a seller whose JSON answer ends but is not JSON is remembered for one hour, and only that seller', () => {
  for (const format of [OBJECT, SCHEMA]) {
    const { sellers, after } = remembering();
    const result = answer('Here it is: {"a":1}', STOP);
    const input = { options: { response_format: format } };
    assert.equal(sellers.note('a', input, result), result);
    assert.equal(sellers.has('a'), true);
    assert.equal(sellers.has('b'), false);
    after(BROKEN_JSON_SELLER.stopMs - 1);
    assert.equal(sellers.has('a'), true);
    after(1);
    assert.equal(sellers.has('a'), false);
    sellers.note('a', input, answer('', STOP));
    assert.equal(sellers.has('a'), true);
    after(-1);
    assert.equal(sellers.has('a'), false);
  }
  assert.equal(BROKEN_JSON_SELLER.stopMs, 60 * 60 * 1000);
});

void test('an answer that is JSON, was cut, calls a tool or was not asked as JSON never counts', () => {
  const { sellers } = remembering();
  for (const [input, result] of [
    [JSON_INPUT, answer('{"a":1}', STOP)],
    [JSON_INPUT, answer(' [1, 2]\n', STOP)],
    [JSON_INPUT, answer('{"a":', LENGTH)],
    [
      JSON_INPUT,
      { ...answer('Looking it up', STOP), finishReason: TOOL_CALLS_DONE },
    ],
    [{}, answer('plain words', STOP)],
    [{ options: { seed: 7 } }, answer('plain words', STOP)],
  ] as const) {
    sellers.note('a', input, result);
    assert.equal(sellers.has('a'), false, JSON.stringify([input, result]));
  }
});

void test('the memory is bounded and forgets the oldest seller first', () => {
  const { sellers } = remembering();
  const broken = answer('no', STOP);
  const names = Array.from(
    { length: BROKEN_JSON_SELLER.remembered + 1 },
    (_, index) => String(index),
  );
  for (const name of names) sellers.note(name, JSON_INPUT, broken);
  assert.equal(sellers.has('0'), false);
  assert.equal(sellers.has('1'), true);
  assert.equal(sellers.has(names.at(-1)!), true);
});

for (const { end, stopped, remembered } of [
  { end: 'ended by its seller', stopped: false, remembered: true },
  { end: 'the buyer stopped itself', stopped: true, remembered: false },
])
  void test(`a paid answer that is not JSON is delivered and paid, and counts when ${end}: ${remembered}`, async (t) => {
    const f = await batchConversation();
    t.after(f.close);
    const quote = await f.quote(1);
    const { nodeId, requestId } = quote.offer;
    const state: SessionState = {
      selections: new Map(),
      sending: new Map(),
      brokenJson: createBrokenJsonSellers(),
    };
    const manager: Parameters<typeof executePaidSession>[0] = {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async () => {
        state.sending.get(requestId)?.();
        if (stopped) state.selections.get(requestId)?.stop?.();
        return {
          value: answer('{"a":', STOP),
          approval: sessionApproval({
            approvedAtomic: '7',
            cumulativeAtomic: '7',
            depositAtomic: '10000',
          }),
        };
      },
    };
    const result = await executePaidSession(
      manager,
      state,
      { nodeId, quote },
      { ...CONVERSATION_INPUT, ...JSON_INPUT },
      new AbortController().signal,
    );
    assert.equal(result.text, '{"a":');
    assert.equal(result.payment?.expectedAtomic, '7');
    assert.equal(state.brokenJson?.has(nodeId), remembered);
  });

async function freeJsonSeller() {
  const seller = await endpoint();
  const buyer = await endpoint();
  seller.setAlpns([[...Buffer.from(FREE_EXECUTION.alpn)]]);
  const f = await freeSellerFixture();
  const { source, options } = f;
  const { params } = source.request;
  const [model] = source.context.models;
  assert.ok(model);
  const served = [REQUEST_OPTIONS.JSON_OBJECT];
  options.nodeId = seller.id().toString();
  options.offer.options = served;
  source.catalog.nodeId = options.nodeId;
  source.context.nodeId = options.nodeId;
  source.context.models = [{ ...model, options: served }];
  source.context.remoteNodeId = buyer.id().toString();
  source.context.catalog = await signPublicV2(source.catalog, async (bytes) =>
    Uint8Array.from(
      seller
        .secretKey()
        .sign([...bytes])
        .toBytes(),
    ),
  );
  params.buyerNodeId = buyer.id().toString();
  params.catalogDigest = await catalogDigestV2(source.catalog);
  params.options = served;
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    createSellerFreeExecution(options),
  );
  const {
    buyer: wallet,
    buyerNodeId: _node,
    catalogDigest: _,
    ...query
  } = params;
  const prepared: PreparedBuyerSelection = {
    config: {
      request: {
        ...query,
        lowestReasoning: null,
        minimumBadge: SELLER_BADGES.DECLARED_USAGE,
        retention: [source.catalog.dataPolicy.retention],
      },
      sellers: [
        {
          owner: options.owner,
          nodeId: options.nodeId,
          relayUrl: null,
          directAddresses: seller.addr().directAddresses(),
        },
      ],
    },
    stats: { rows: new Map(), save: async () => {} },
    discovery: undefined,
  };
  const dependencies = freeBuyerDependencies(prepared, {
    endpoint: buyer,
    buyer: wallet,
    relayOnly: false,
    now: options.now,
  });
  return {
    nodeId: options.nodeId,
    text: f.setText,
    remembered: () => rememberedFor(prepared.stats).brokenJson,
    async ask(sequence: number) {
      const { quote, input } = await f.request(sequence);
      const { messages, maxTokens } = input;
      return dependencies.execute(
        { nodeId: options.nodeId, quote },
        buildFreeExecutionRequest(quote, {
          messages,
          maxTokens,
          ...JSON_INPUT,
        }),
        freeSellerSignal(),
      );
    },
    async close() {
      await buyer.close();
      await server.close();
    },
  };
}

void test(
  'a free answer that is not JSON is delivered, and its seller is remembered by the same buyer',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const f = await freeJsonSeller();
    t.after(f.close);
    f.text('{}');
    assert.equal((await f.ask(1)).text, '{}');
    assert.equal(f.remembered().has(f.nodeId), false);
    f.text('sorry');
    assert.equal((await f.ask(2)).text, 'sorry');
    assert.equal(f.remembered().has(f.nodeId), true);
  },
);

void test('the paid runtime notes in the memory the free path uses', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-broken-json-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  await mkdir(join(home, 'buyer'), { recursive: true, mode: 0o700 });
  const states: SessionState[] = [];
  Reflect.set(globalThis, 'capturedSessionStates', states);
  const real = import.meta.resolve('@gyblos/buyer/session-manager');
  const capturing = `import * as real from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
export function makeManager(...args) {
  globalThis.capturedSessionStates.push(args[3]);
  return real.makeManager(...args);
}`;
  const hooks = registerHooks({
    resolve: (name, context, next) =>
      name === './session-manager' &&
      context.parentURL?.endsWith('/buyer/src/session-startup.ts')
        ? {
            url: 'data:text/javascript,' + encodeURIComponent(capturing),
            shortCircuit: true,
          }
        : next(name, context),
  });
  let close = async () => {};
  t.after(async () => {
    await close();
    hooks.deregister();
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  const stats = { rows: new Map(), async save() {} };
  const context = {
    prepared: {
      config: {
        request: { network: 'devnet', maxAtomic: '1000' },
        sellers: [],
        discovery: { open: true },
        session: { depositAtomic: '10000', lifetimeMs: 3_600_000 },
      },
      stats,
    },
    endpoint: {},
    relayOnly: false,
    role: {
      role: P2P_ROLES.BUYER,
      buyer: '2'.repeat(32),
      mint: '1'.repeat(32),
      rpcUrl: 'http://127.0.0.1:1',
    },
    dependencies: {},
  } as unknown as Parameters<BuyerExecutionFactory>[0];
  const { startSessionQuoteRuntime } = await import(
    new URL('./session-startup.ts', real).href
  );
  const runtime = await startSessionQuoteRuntime(context, {});
  close = () => runtime.close();
  assert.equal(states.length, 1);
  assert.equal(states[0]!.brokenJson, rememberedFor(stats).brokenJson);
  assert.ok(states[0]!.brokenJson);
});
