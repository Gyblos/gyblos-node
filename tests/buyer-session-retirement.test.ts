import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { batchSessionPathsIn } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { BATCH_CHANNEL_STATUS } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';

const SINGLE = {};
const none = async () => new Set<string>();
const POOL = {
  session: { totalDepositAtomic: '2' },
  routing: parseBuyerRoutingPolicy({ allowPinnedFallback: true }),
};
const prices = {
  inputAtomicPerMtok: '1000000000000',
  outputAtomicPerMtok: '1000000000000',
};

async function market(
  order: string[],
  options: {
    failures?: Set<string>;
    refused?: string[];
    configPin?: string;
    pricier?: string;
  } = {},
) {
  const { quote } = await batchQuote();
  const refused = new Set(options.refused ?? ['A']);
  const paid: string[] = [];
  const selections: (string | undefined)[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, policy) {
      const pinned =
        'pinnedNodeId' in policy ? policy.pinnedNodeId : options.configPin;
      selections.push(pinned);
      const usable = (id: string) =>
        !excluded.has(id) &&
        !options.failures?.has(id) &&
        (id !== options.pricier ||
          BigInt(policy.priceCeilings.inputAtomicPerMtok) >
            BigInt(quote.offer.prices.inputAtomicPerMtok));
      const nodeId = pinned
        ? usable(pinned)
          ? pinned
          : undefined
        : order.find(usable);
      if (!nodeId) throw new Error('No seller');
      return { nodeId, quote };
    },
    async paid(winner) {
      paid.push(winner.nodeId);
      if (refused.delete(winner.nodeId))
        throw new retiring.RetiredSellerChannel(winner.nodeId);
      return winner.nodeId;
    },
  };
  return { ports, paid, selections };
}

async function run(
  ports: BuyerRoutePorts<string>,
  pinnedNodeId?: string,
  excluded = new Set<string>(),
) {
  const signal = new AbortController().signal;
  while (true) {
    const winner = await ports.select(excluded, signal, {
      pinnedNodeId,
      priceCeilings: prices,
    });
    if (excluded.has(winner.nodeId)) return undefined;
    excluded.add(winner.nodeId);
    const result = await ports.paid(winner, signal);
    if (result !== undefined)
      return { result, refused: !!ports.takeRefusal?.() };
    assert.equal(ports.takeRefusal?.(), true);
  }
}

void test('a request on a retired channel moves to a seller that already holds a usable channel before any new deposit', async () => {
  const { ports, paid } = await market(['A', 'B', 'C']);
  const routed = retiring
    .refusals({}, POOL, async () => ['C'], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'C');
  assert.deepEqual(paid, ['A', 'C']);
});

void test('a hard pin keeps its seller and continues on a new channel', async () => {
  const { ports, paid } = await market(['A', 'B']);
  const routed = retiring
    .refusals({}, SINGLE, async () => ['B'], none)
    .route(ports);
  assert.deepEqual(await run(routed, 'A'), { result: 'A', refused: false });
  assert.deepEqual(paid, ['A', 'A']);
});

void test('a soft pool pin falls back to another seller after a retirement', async () => {
  const { ports, paid } = await market(['A', 'B']);
  const routed = retiring.refusals({}, POOL, async () => [], none).route(ports);
  assert.equal((await run(routed, 'A'))?.result, 'B');
  assert.deepEqual(paid, ['A', 'B']);
});

void test('with no other seller the request continues with the same seller on a new channel', async () => {
  const { ports, paid } = await market(['A']);
  const routed = retiring
    .refusals({}, SINGLE, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A', 'A']);
});

void test('an unrelated failure is never turned into another seller attempt', async () => {
  const { ports, selections } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals({}, SINGLE, async () => ['B'], none)
    .route({
      ...ports,
      paid: async () => {
        throw new Error('synthetic failure');
      },
    });
  await assert.rejects(run(routed), /synthetic failure/);
  assert.equal(selections.length, 1);
});

void test('a seller that settled early is deprioritized but still used when it is the only one left', async () => {
  const state: retiring.RetirementState = {};
  const terms: PaymentSessionTerms = {
    buyer: 'buyer',
    buyerNodeId: 'buyer node',
    owner: 'owner',
    sellerNodeId: 'A',
    network: 'network',
    mint: 'mint',
    payTo: 'pay to',
    feePayer: 'fee payer',
    authorizer: 'authorizer',
    treasury: 'treasury',
    protocolFeeBps: 0,
    withdrawDelaySeconds: 900,
    depositAtomic: '1',
    expiresAt: 1,
  };
  const observe = retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  );
  const signal = new AbortController().signal;
  const paths = batchSessionPathsIn(
    { GYBLOS_HOME: '/nonexistent' },
    P2P_ROLES.BUYER,
  );
  assert.equal(
    await observe(paths, terms, 'channel', signal),
    BATCH_CHANNEL_STATUS.ADVANCED,
  );
  assert.equal(
    await retiring.observe(
      state,
      { observeChannel: async () => assert.fail('cached') },
      '',
    )(paths, terms, 'channel', signal),
    BATCH_CHANNEL_STATUS.ADVANCED,
  );
  for (const [config, pinnedNodeId, expected] of [
    [POOL, 'A', 'B'],
    [SINGLE, 'A', 'A'],
  ] as const) {
    const { ports } = await market(['A', 'B'], { refused: [] });
    const routed = retiring
      .refusals(state, config, async () => [], none)
      .route(ports);
    assert.equal((await run(routed, pinnedNodeId))?.result, expected);
  }
  for (const [failures, expected] of [
    [new Set<string>(), 'B'],
    [new Set(['B']), 'A'],
  ] as const) {
    const { ports } = await market(['A', 'B'], { failures, refused: [] });
    const routed = retiring
      .refusals(state, SINGLE, async () => [], none)
      .route(ports);
    assert.equal((await run(routed))?.result, expected);
  }
});

void test('a channel found settled early during the final reuse check refuses the request before it is sent', async () => {
  const { UnsentSellerChoiceError } =
    await import('@gyblos/node/buyer-session');
  const { SESSION_CODES } = await import('@gyblos/protocol/payment-session');
  const state: retiring.RetirementState = {};
  const read = retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  );
  const { quote } = await batchQuote();
  const signal = new AbortController().signal;
  const paths = batchSessionPathsIn(
    { GYBLOS_HOME: '/nonexistent' },
    P2P_ROLES.BUYER,
  );
  const terms: PaymentSessionTerms = {
    buyer: 'buyer',
    buyerNodeId: 'buyer node',
    owner: 'owner',
    sellerNodeId: quote.offer.nodeId,
    network: 'network',
    mint: 'mint',
    payTo: 'pay to',
    feePayer: 'fee payer',
    authorizer: 'authorizer',
    treasury: 'treasury',
    protocolFeeBps: 0,
    withdrawDelaySeconds: 900,
    depositAtomic: '1',
    expiresAt: 1,
  };
  const { checkReusableChannel } = retiring.channels(
    state,
    async (_quote: typeof quote, current: AbortSignal) => {
      await read(paths, terms, 'channel', current);
    },
    async () => undefined,
  );
  await assert.rejects(
    checkReusableChannel(quote, signal),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN &&
      error.nodeId === quote.offer.nodeId,
  );
  await checkReusableChannel(quote, signal);
});

void test('a soft pool pin with no funded alternative still moves away from the configured pin', async () => {
  const { ports, paid } = await market(['A', 'B'], { configPin: 'A' });
  const routed = retiring.refusals({}, POOL, async () => [], none).route(ports);
  assert.equal((await run(routed, 'A'))?.result, 'B');
  assert.deepEqual(paid, ['A', 'B']);
});

void test('a pool retirement never moves to a pricier seller unless higher-price fallback is allowed', async () => {
  for (const [allowHigherPriceFallback, expected] of [
    [false, 'A'],
    [true, 'B'],
  ] as const) {
    const { ports } = await market(['A', 'B'], { pricier: 'B' });
    const config = {
      ...POOL,
      routing: parseBuyerRoutingPolicy({
        allowPinnedFallback: true,
        allowHigherPriceFallback,
      }),
    };
    const routed = retiring
      .refusals({}, config, async () => [], none)
      .route(ports);
    assert.equal((await run(routed))?.result, expected);
  }
});

void test('an unrelated channel check failure is never replaced by an earlier retirement of the same seller', async () => {
  const state: retiring.RetirementState = {};
  const { quote } = await batchQuote();
  const observe = retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  );
  await observe(
    batchSessionPathsIn({ GYBLOS_HOME: '/nonexistent' }, P2P_ROLES.BUYER),
    {
      buyer: 'buyer',
      buyerNodeId: 'buyer node',
      owner: 'owner',
      sellerNodeId: quote.offer.nodeId,
      network: 'network',
      mint: 'mint',
      payTo: 'pay to',
      feePayer: 'fee payer',
      authorizer: 'authorizer',
      treasury: 'treasury',
      protocolFeeBps: 0,
      withdrawDelaySeconds: 900,
      depositAtomic: '1',
      expiresAt: 1,
    },
    'picker channel',
    new AbortController().signal,
  );
  const failing = retiring.check(state, async (_quote: typeof quote) => {
    throw new Error('synthetic unrelated failure');
  });
  await assert.rejects(failing(quote), /synthetic unrelated failure/);
});

function advancedTerms(sellerNodeId: string): PaymentSessionTerms {
  return {
    buyer: 'buyer',
    buyerNodeId: 'buyer node',
    owner: 'owner',
    sellerNodeId,
    network: 'network',
    mint: 'mint',
    payTo: 'pay to',
    feePayer: 'fee payer',
    authorizer: 'authorizer',
    treasury: 'treasury',
    protocolFeeBps: 0,
    withdrawDelaySeconds: 900,
    depositAtomic: '1',
    expiresAt: 1,
  };
}
async function retire(
  state: retiring.RetirementState,
  sellerNodeId: string,
  channelId: string,
) {
  await retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  )(
    batchSessionPathsIn({ GYBLOS_HOME: '/nonexistent' }, P2P_ROLES.BUYER),
    advancedTerms(sellerNodeId),
    channelId,
    new AbortController().signal,
  );
}

void test('a later request keeps the normal ranking instead of probing sellers that hold pool channels', async () => {
  const state: retiring.RetirementState = {};
  await retire(state, 'A', 'retired A');
  const { ports, paid } = await market(['A', 'C', 'B'], { refused: [] });
  const routed = retiring
    .refusals(
      state,
      POOL,
      async () => ['B'],
      async () => new Set(),
    )
    .route(ports);
  assert.equal((await run(routed))?.result, 'C');
  assert.deepEqual(paid, ['C']);
});

void test('a fresh buyer never selects a seller retired in its journal, even as the fallback for another retirement', async () => {
  const { ports, paid } = await market(['A', 'B'], { refused: ['B'] });
  const routed = retiring
    .refusals(
      {},
      SINGLE,
      async () => [],
      async () => new Set(['A']),
    )
    .route(ports);
  assert.equal((await run(routed))?.result, 'B');
  assert.deepEqual(paid, ['B', 'B']);
});

void test('the final reuse check refuses a channel already retired even when its detection was consumed', async () => {
  const { UnsentSellerChoiceError } =
    await import('@gyblos/node/buyer-session');
  const { SESSION_CODES } = await import('@gyblos/protocol/payment-session');
  const state: retiring.RetirementState = {};
  const { quote } = await batchQuote();
  await retire(state, quote.offer.nodeId, 'retired channel');
  await retiring.check(state, async (_quote: typeof quote) => {})(quote);
  const { checkReusableChannel } = retiring.channels(
    state,
    async (_quote: typeof quote) => {},
    async () => 'retired channel',
  );
  await assert.rejects(
    checkReusableChannel(quote),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN,
  );
});

void test('a seller whose first replacement is still unfunded stays selectable until that replacement is funded', async (t) => {
  const { renewBatchSession } =
    await import('@gyblos/payments-upto/batch-session');
  const { sessionRig } = await import('./support/batch-session');
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.dispose();
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: {
      ...rig.terms,
      depositAtomic: '960',
      expiresAt: rig.terms.expiresAt + 1,
    },
    now: rig.now,
    observe: async () => assert.fail('a retired channel is not observed'),
    totalBudgetAtomic: '1000',
    retire: true,
  });
  const environment = { GYBLOS_HOME: rig.root };
  const state: retiring.RetirementState = {};
  await retire(state, rig.terms.sellerNodeId, channelId);
  assert.deepEqual(
    [...(await retiring.journalExcluded(state, environment))],
    [],
  );
});
