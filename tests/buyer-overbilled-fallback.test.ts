import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  type BuyerBusyPolicy,
} from '@gyblos/core/constants';
import {
  InsufficientWalletBalanceError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { batchQuote } from './support/batch-quote';
import { none } from './support/session-retirement';

const LISTED = { A: '1000000', B: '800000', C: '900000', D: '1100000' };
type Seller = keyof typeof LISTED;
const SELLERS: readonly Seller[] = ['A', 'B', 'C', 'D'];
const both = (price: string) => ({
  inputAtomicPerMtok: price,
  outputAtomicPerMtok: price,
});
const FAILURES = {
  'is busy': () => new UnsentSellerBusyError('B', false),
  'needs a deposit the wallet cannot cover': () =>
    new InsufficientWalletBalanceError({
      required_atomic: '1000000',
      balance_atomic: '0',
      network: 'network',
      mint: 'mint',
      deposit_address: 'wallet',
    }),
};

async function ask(
  failure: () => Error,
  {
    onBusy = BUYER_BUSY_POLICIES.REROUTE,
    listed = ['A', 'B'],
    marks = 1,
    levels = {},
  }: {
    onBusy?: BuyerBusyPolicy;
    listed?: Seller[];
    marks?: number;
    levels?: Partial<Record<Seller, ReasoningLevel>>;
  } = {},
) {
  const { quote } = await batchQuote();
  const state: retiring.RetirementState = {};
  const policy = parseBuyerRoutingPolicy({ allowPinnedFallback: true, onBusy });
  const { onOverbilled } = retiring.overbilledPort(state);
  for (let mark = 0; mark < marks; mark += 1)
    onOverbilled('A', OVERBILLED_KINDS.INFLATED);
  const asked: string[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, { pinnedNodeId, priceCeilings }) {
      const nodeId = SELLERS.find(
        (seller) =>
          listed.includes(seller) &&
          !excluded.has(seller) &&
          (!pinnedNodeId || pinnedNodeId === seller) &&
          BigInt(LISTED[seller]) <= BigInt(priceCeilings.inputAtomicPerMtok),
      );
      if (!nodeId) throw new Error('No seller');
      const prices = both(LISTED[nodeId]);
      const reasoning = levels[nodeId] ?? quote.offer.reasoning;
      return {
        nodeId,
        quote: { ...quote, offer: { ...quote.offer, prices, reasoning } },
      };
    },
    async paid({ nodeId }) {
      asked.push(nodeId);
      if (nodeId === 'B') throw failure();
      return nodeId;
    },
  };
  const router = createBuyerRouter({
    policy,
    priceCeilings: both('2000000'),
    unresolved: async () => false,
    reference: async () => undefined,
  });
  const routed = retiring
    .refusals(state, { session: {}, routing: policy }, async () => ['A'], none)
    .route(ports);
  try {
    const { result } = await router.execute(
      routed,
      new AbortController().signal,
    );
    return { result, asked };
  } finally {
    await router.close();
  }
}

for (const [reason, failure] of Object.entries(FAILURES)) {
  void test(`a cheaper seller that ${reason} gives the question back to the seller with one inflated answer`, async () => {
    assert.deepEqual(await ask(failure), { result: 'A', asked: ['B', 'A'] });
  });
  void test(`a cheaper seller that ${reason} never moves the question to a seller dearer than the first choice`, async () => {
    await assert.rejects(ask(failure, { listed: ['B', 'D'] }));
    await assert.rejects(ask(failure, { listed: ['A', 'B', 'D'], marks: 3 }));
  });
}

void test('another seller within the price of the first choice still goes before the one with an inflated answer', async () => {
  const { result, asked } = await ask(FAILURES['is busy'], {
    listed: ['A', 'B', 'C'],
  });
  assert.equal(result, 'C');
  assert.deepEqual(asked, ['B', 'C']);
});

void test('one inflated answer never lowers the reasoning level of the question', async () => {
  const { HIGH, LOW, OFF } = REASONING_LEVELS;
  const answered = async (other: ReasoningLevel) =>
    (
      await ask(FAILURES['is busy'], {
        listed: ['A', 'C'],
        levels: { A: HIGH, C: other },
      })
    ).asked;
  assert.deepEqual(await answered(OFF), ['A']);
  assert.deepEqual(await answered(LOW), ['A']);
  assert.deepEqual(await answered(HIGH), ['C']);
});

void test('a buyer set not to move from a busy seller keeps the seller with one inflated answer', async () => {
  for (const onBusy of [BUYER_BUSY_POLICIES.WAIT, BUYER_BUSY_POLICIES.REJECT])
    assert.deepEqual(await ask(FAILURES['is busy'], { onBusy }), {
      result: 'A',
      asked: ['A'],
    });
});
