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
    retiring.overbilledPort(state).onOverbilled('A');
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
