import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { batchSessionPathsIn } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { OVERBILLED_KINDS, type OverbilledKind } from '@gyblos/node/constants';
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

const HOUR = 3_600_000;
const mark =
  (kind: OverbilledKind) =>
  (state: retiring.RetirementState, nodeId: string, times = 1) => {
    const { onOverbilled } = retiring.overbilledPort(state);
    for (let answer = 0; answer < times; answer += 1)
      onOverbilled(nodeId, kind);
  };
const inflate = mark(OVERBILLED_KINDS.INFLATED);
const exceedSlightly = mark(OVERBILLED_KINDS.SLIGHT);
const stopPaying = (state: retiring.RetirementState, nodeId: string) =>
  retiring
    .overbilledPort(state)
    .onOverbilled(nodeId, OVERBILLED_KINDS.IMPOSSIBLE);
async function refused(
  { state, routed, paid }: Awaited<ReturnType<typeof routing>>,
  nodeId: string,
) {
  const before = paid.length;
  assert.deepEqual(retiring.stoppedSellers(state), [nodeId]);
  await assert.rejects(run(routed));
  assert.equal(paid.length, before);
}
async function routing(order: string[], config: object = POOL) {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(order, { refused: [] });
  const routed = retiring
    .refusals(state, config, async () => [], none)
    .route(ports);
  return { state, routed, paid };
}

void test('one or two inflated answers never leave a person without the only seller', async () => {
  const { state, routed } = await routing(['A']);
  for (let answer = 1; answer <= 2; answer += 1) {
    inflate(state, 'A');
    assert.equal((await run(routed))?.result, 'A');
  }
});

void test('one inflated answer is enough to prefer another seller', async () => {
  const { state, routed } = await routing(['A', 'B']);
  inflate(state, 'A');
  assert.equal((await run(routed))?.result, 'B');
});

void test('one inflated answer never moves a person off the seller they picked', async () => {
  for (const config of [POOL, SINGLE]) {
    const { state, routed } = await routing(['A', 'B'], config);
    inflate(state, 'A', 2);
    assert.equal((await run(routed, 'A'))?.result, 'A');
  }
});

void test('the third inflated answer in 24 hours stops the seller for one hour, and the next one for another', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seller = await routing(['A']);
  const { state, routed } = seller;
  inflate(state, 'A', 2);
  t.mock.timers.tick(HOUR);
  inflate(state, 'A');
  await refused(seller, 'A');
  t.mock.timers.tick(HOUR - 1);
  await refused(seller, 'A');
  t.mock.timers.tick(1);
  assert.equal((await run(routed))?.result, 'A');
  inflate(state, 'A');
  await refused(seller, 'A');
  t.mock.timers.tick(HOUR);
  assert.equal((await run(routed))?.result, 'A');
});

void test('inflated answers older than 24 hours are forgotten', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { state, routed, paid } = await routing(['A', 'B']);
  inflate(state, 'A', 2);
  t.mock.timers.tick(24 * HOUR);
  assert.equal((await run(routed))?.result, 'A');
  inflate(state, 'A', 2);
  assert.equal((await run(routed))?.result, 'B');
  assert.equal(retiring.stoppedSellers(state).includes('A'), false);
  assert.deepEqual(paid, ['A', 'B']);
});

void test('a clock set back never makes a stop longer nor counts an answer from the future', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 48 * HOUR });
  const { state, routed } = await routing(['A']);
  inflate(state, 'A', 3);
  t.mock.timers.setTime(24 * HOUR);
  assert.deepEqual(retiring.stoppedSellers(state), []);
  inflate(state, 'A');
  assert.equal((await run(routed))?.result, 'A');
});

void test('any number of small excesses never stops the only seller, but another one is preferred for 24 hours', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const alone = await routing(['A']);
  exceedSlightly(alone.state, 'A', 20);
  assert.equal((await run(alone.routed))?.result, 'A');
  const { state, routed } = await routing(['A', 'B']);
  exceedSlightly(state, 'A');
  t.mock.timers.tick(24 * HOUR - 1);
  assert.equal((await run(routed))?.result, 'B');
  t.mock.timers.tick(1);
  assert.equal((await run(routed))?.result, 'A');
});

void test('a small excess does not complete, renew or forget the count of inflated answers', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seller = await routing(['A']);
  const { state, routed } = seller;
  exceedSlightly(state, 'A', 2);
  inflate(state, 'A');
  assert.equal((await run(routed))?.result, 'A');
  inflate(state, 'A');
  exceedSlightly(state, 'A', 3);
  assert.equal((await run(routed))?.result, 'A');
  inflate(state, 'A');
  exceedSlightly(state, 'A');
  await refused(seller, 'A');
  t.mock.timers.tick(HOUR);
  exceedSlightly(state, 'A');
  assert.equal((await run(routed))?.result, 'A');
});

void test('an impossible input count stops the seller for one hour at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seller = await routing(['A']);
  stopPaying(seller.state, 'A');
  await refused(seller, 'A');
  t.mock.timers.tick(HOUR);
  assert.equal((await run(seller.routed))?.result, 'A');
});

void test('an inflated answer that arrives during a stop does not end it', async () => {
  const seller = await routing(['A']);
  stopPaying(seller.state, 'A');
  inflate(seller.state, 'A');
  await refused(seller, 'A');
});

void test('the seller with an inflated answer keeps the question when the other one stops delivering', async () => {
  const state: retiring.RetirementState = {};
  const { ports } = await market(['A', 'B'], { refused: [] });
  const find = ports.select;
  ports.select = async (...asked) => {
    const winner = await find(...asked);
    if (winner.nodeId === 'B')
      retiring.undeliveredPort(state).onUndelivered('B');
    return winner;
  };
  inflate(state, 'A');
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'A');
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
  stopPaying(state, 'A');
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
  stopPaying(state, 'A');
  assert.equal((await run(routed))?.result, 'B');
  assert.deepEqual(paid, ['A', 'B']);
});

void test('a hard pin on an overbilled seller is refused rather than moved to another seller', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const routed = retiring
    .refusals(state, SINGLE, async () => [], none)
    .route(ports);
  stopPaying(state, 'A');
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
  stopPaying(state, 'A');
  assert.equal((await run(routed, 'A'))?.result, 'B');
  assert.deepEqual(paid, ['B']);
});

void test('a soft pin on an overbilled seller never moves to a pricier seller unless higher-price fallback is allowed', async () => {
  for (const [allowHigherPriceFallback, expected] of [
    [false, undefined],
    [true, 'B'],
  ] as const) {
    const state: retiring.RetirementState = {};
    const { ports, paid } = await market(['A', 'B'], {
      refused: [],
      pricier: 'B',
    });
    const config = {
      ...POOL,
      routing: parseBuyerRoutingPolicy({
        allowPinnedFallback: true,
        allowHigherPriceFallback,
      }),
    };
    const routed = retiring
      .refusals(state, config, async () => [], none)
      .route(ports);
    stopPaying(state, 'A');
    const moved = await run(routed, 'A').then(
      (outcome) => outcome?.result,
      () => undefined,
    );
    assert.equal(moved, expected);
    assert.deepEqual(paid, expected ? ['B'] : []);
  }
});

void test('a retry is not sent to a seller marked overbilled while the first attempt was in flight', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A'], { refused: ['A'] });
  const send = ports.paid;
  let sends = 0;
  ports.paid = async (winner, signal) => {
    sends += 1;
    if (sends === 1) stopPaying(state, 'A');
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
  const sellers = Array.from(
    { length: BATCH_SESSION_DEFAULTS.maxSessions },
    (_, index) => `S${index}`,
  );
  for (const nodeId of sellers) stopPaying(state, nodeId);
  stopPaying(state, 'NEW');
  const { ports, paid } = await market(['NEW', 'S0', 'X'], { refused: [] });
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(ports);
  assert.equal((await run(routed))?.result, 'S0');
  assert.deepEqual(paid, ['S0']);
});
