import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { batchSessionPathsIn } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BATCH_CHANNEL_STATUS } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import {
  advancedTerms,
  market,
  none,
  POOL,
  prices,
  retire,
  run,
  SINGLE,
} from './support/session-retirement';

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

void test('a seller is not selected again after a paid reveal failure', async () => {
  const state: retiring.RetirementState = {};
  const { ports } = await market(['A', 'B'], { refused: [] });
  const attempts: string[] = [];
  const failure = (nodeId: string) =>
    new PaidUndeliveredError(new Error(SESSION_CODES.UNVERIFIED), nodeId, {
      approvedAtomic: '1',
      cumulativeAtomic: '1',
      depositAtomic: '2',
    });
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route({
      ...ports,
      async paid(winner, signal, sending, progress) {
        attempts.push(winner.nodeId);
        if (winner.nodeId === 'A') throw failure(winner.nodeId);
        return ports.paid(winner, signal, sending, progress);
      },
    });
  await assert.rejects(
    run(routed),
    (error) => error instanceof PaidUndeliveredError,
  );
  const second = await run(routed).then(
    (result) => result,
    () => undefined,
  );
  assert.equal(second?.result, 'B');
  assert.deepEqual(attempts, ['A', 'B']);
});

void test('a paid failure after a verified reveal does not exclude its seller', async () => {
  const state: retiring.RetirementState = {};
  const { ports } = await market(['A', 'B'], { refused: [] });
  const attempts: string[] = [];
  let thrown = false;
  const revealed = (nodeId: string) =>
    new PaidUndeliveredError(
      new Error(SESSION_CODES.UNVERIFIED),
      nodeId,
      {
        approvedAtomic: '1',
        cumulativeAtomic: '1',
        depositAtomic: '2',
      },
      true,
    );
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route({
      ...ports,
      async paid(winner, signal, sending, progress) {
        attempts.push(winner.nodeId);
        if (winner.nodeId === 'A' && !thrown) {
          thrown = true;
          throw revealed(winner.nodeId);
        }
        return ports.paid(winner, signal, sending, progress);
      },
    });
  await assert.rejects(
    run(routed),
    (error) => error instanceof PaidUndeliveredError,
  );
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(attempts, ['A', 'A']);
});

void test('a seller marked undelivered by a recovered sealed block is not selected again', async () => {
  const state: retiring.RetirementState = {};
  retiring.undeliveredPort(state).onUndelivered('A');
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'B');
  assert.deepEqual(paid, ['B']);
});

void test('re-reporting an excluded seller at capacity never readmits another excluded seller', async () => {
  const state: retiring.RetirementState = {};
  const { onUndelivered } = retiring.undeliveredPort(state);
  const sellers = Array.from(
    { length: BATCH_SESSION_DEFAULTS.maxSessions },
    (_, index) => `S${index}`,
  );
  for (const nodeId of sellers) onUndelivered(nodeId);
  onUndelivered(sellers[sellers.length - 1]!);
  const { ports, paid } = await market([sellers[0]!, 'X'], { refused: [] });
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'X');
  assert.deepEqual(paid, ['X']);
});

void test('a free offer from a seller stopped for an overbilled paid answer is still selected', async () => {
  const state: retiring.RetirementState = {};
  const free = (await batchQuote(true)).quote;
  const paidQuote = (await batchQuote()).quote;
  const ports: BuyerRoutePorts<string> = {
    async free(winner) {
      return winner.nodeId;
    },
    async select(excluded) {
      return excluded.has('A')
        ? { nodeId: 'B', quote: paidQuote }
        : { nodeId: 'A', quote: free };
    },
    async paid(winner) {
      return winner.nodeId;
    },
  };
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  retiring.overbilledPort(state).onOverbilled('A');
  const winner = await routed.select(new Set(), new AbortController().signal, {
    pinnedNodeId: undefined,
    priceCeilings: prices,
  });
  assert.equal(winner.nodeId, 'A');
});

void test('a free seller a request moved to is refused when it is marked undelivered before the next select', async () => {
  const state: retiring.RetirementState = {};
  const free = (await batchQuote(true)).quote;
  const paidQuote = (await batchQuote()).quote;
  const ports: BuyerRoutePorts<string> = {
    async free(winner) {
      return winner.nodeId;
    },
    async select(excluded) {
      return excluded.has('A')
        ? { nodeId: 'B', quote: free }
        : { nodeId: 'A', quote: paidQuote };
    },
    async paid(winner) {
      if (winner.nodeId === 'A') throw new retiring.RetiredSellerChannel('A');
      return winner.nodeId;
    },
  };
  const signal = new AbortController().signal;
  const policy = { pinnedNodeId: undefined, priceCeilings: prices };
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  const first = await routed.select(new Set(), signal, policy);
  assert.equal(first.nodeId, 'A');
  assert.equal(await routed.paid(first, signal), undefined);
  retiring.undeliveredPort(state).onUndelivered('B');
  await assert.rejects(
    routed.select(new Set(), signal, policy),
    UnsentSellerChoiceError,
  );
});

void test('a seller reported as overbilled is left out of later requests, which move to another seller', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'A');
  retiring.overbilledPort(state).onOverbilled('A');
  assert.equal((await run(routed))?.result, 'B');
  assert.deepEqual(paid, ['A', 'B']);
});

void test('a hard pin on an overbilled seller is refused rather than moved to another seller', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route(ports);
  retiring.overbilledPort(state).onOverbilled('A');
  await assert.rejects(
    run(routed, 'A'),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNAVAILABLE,
  );
  assert.deepEqual(paid, []);
});

void test('a soft pin on an overbilled seller moves the request to another seller', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  retiring.overbilledPort(state).onOverbilled('A');
  assert.equal((await run(routed, 'A'))?.result, 'B');
  assert.deepEqual(paid, ['B']);
});

void test('a retry is not sent to a seller marked overbilled while the first attempt was in flight', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A'], { refused: ['A'] });
  const send = ports.paid;
  let sends = 0;
  ports.paid = async (winner, signal) => {
    sends += 1;
    if (sends === 1) retiring.overbilledPort(state).onOverbilled('A');
    return send(winner, signal);
  };
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  await assert.rejects(
    run(routed),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNAVAILABLE,
  );
  assert.deepEqual(paid, ['A']);
});

void test('at capacity the oldest overbilled seller is released and selectable again, the newest stays excluded', async () => {
  const state: retiring.RetirementState = {};
  const { onOverbilled } = retiring.overbilledPort(state);
  const sellers = Array.from(
    { length: BATCH_SESSION_DEFAULTS.maxSessions },
    (_, index) => `S${index}`,
  );
  for (const nodeId of sellers) onOverbilled(nodeId);
  onOverbilled('NEW');
  const { ports, paid } = await market(['NEW', 'S0', 'X'], { refused: [] });
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'S0');
  assert.deepEqual(paid, ['S0']);
});
