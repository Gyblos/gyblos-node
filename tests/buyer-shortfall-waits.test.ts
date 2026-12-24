import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';

import { batchQuote } from './support/batch-quote';
import { none, POOL, prices } from './support/session-retirement';

const BUSY_AT = { QUESTION: 'question', PRICE: 'price', NEVER: 'never' };
const ANSWER = 'answered by A';

type Quote = Awaited<ReturnType<typeof batchQuote>>['quote'];
const priced = (quote: Quote, times: bigint): Quote => ({
  ...quote,
  offer: {
    ...quote.offer,
    prices: {
      inputAtomicPerMtok: String(
        BigInt(quote.offer.prices.inputAtomicPerMtok) * times,
      ),
      outputAtomicPerMtok: String(
        BigInt(quote.offer.prices.outputAtomicPerMtok) * times,
      ),
    },
  },
});

const within = ({ offer }: Quote, limits: typeof prices) =>
  BigInt(offer.prices.inputAtomicPerMtok) <=
    BigInt(limits.inputAtomicPerMtok) &&
  BigInt(offer.prices.outputAtomicPerMtok) <=
    BigInt(limits.outputAtomicPerMtok);

async function shortOfMoney(
  t: TestContext,
  busyAt: string,
  times: Record<string, bigint> = {},
  sellers = ['A', 'B'],
  onBusy?: string,
) {
  const { quote } = await batchQuote();
  const quoteOf = (nodeId: string) => ({
    nodeId,
    quote: priced(quote, times[nodeId] ?? 1n),
  });
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(onBusy && { onBusy }),
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async (nodeId) => quoteOf(nodeId).quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const paid: string[] = [];
  let free = busyAt === BUSY_AT.QUESTION;
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    relist: async () => {
      if (busyAt !== BUSY_AT.PRICE || free) return false;
      free = true;
      return true;
    },
    async select(excluded, _signal, policy) {
      const nodeId = sellers.find(
        (id) =>
          (policy.pinnedNodeId ?? id) === id &&
          (free || id !== 'A') &&
          !excluded.has(id) &&
          within(quoteOf(id).quote, policy.priceCeilings),
      );
      if (!nodeId)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return quoteOf(nodeId);
    },
    async paid({ nodeId }) {
      paid.push(nodeId);
      if (nodeId === 'B')
        throw new InsufficientWalletBalanceError({
          required_atomic: '1000000',
          balance_atomic: '0',
          network: 'network',
          mint: 'mint',
          deposit_address: 'buyer',
        });
      if (busyAt === BUSY_AT.QUESTION && paid.length === 1)
        throw new UnsentSellerBusyError('A', true);
      return ANSWER;
    },
  };
  const long = retiring.refusals(
    {},
    {
      ...POOL,
      sawBusy: (nodeId) => busyAt === BUSY_AT.PRICE && nodeId === 'A',
    },
    async () => sellers.filter((id) => id !== 'B'),
    none,
  );
  const routed = {
    ...long.route(ports),
    relist: long.relisting(ports.relist!),
  };
  const asking = router.execute(routed, AbortSignal.timeout(20_000));
  return { asking, paid };
}

for (const [busyAt, order] of [
  [BUSY_AT.QUESTION, ['A', 'B', 'A']],
  [BUSY_AT.PRICE, ['B', 'A']],
] as const)
  void test(`a buyer whose deposit is with a seller busy at the ${busyAt} waits for it when the wallet cannot pay another`, async (t) => {
    const { asking, paid } = await shortOfMoney(t, busyAt);
    assert.equal((await asking).result, ANSWER);
    assert.deepEqual(paid, order);
  });

void test('a buyer set to wait also waits for the seller that holds its deposit', async (t) => {
  const { WAIT } = BUYER_BUSY_POLICIES;
  const { asking, paid } = await shortOfMoney(
    t,
    BUSY_AT.PRICE,
    {},
    ['B', 'A'],
    WAIT,
  );
  assert.equal((await asking).result, ANSWER);
  assert.deepEqual(paid, ['B', 'A']);
});

void test('a buyer whose deposit is with a seller that is not busy hears that the wallet cannot pay another', async (t) => {
  const { asking, paid } = await shortOfMoney(t, BUSY_AT.NEVER);
  await assert.rejects(asking, InsufficientWalletBalanceError);
  assert.deepEqual(paid, ['B']);
});

void test('a buyer that waits because its wallet is short never pays more than the price it was already given', async (t) => {
  for (const [sellers, times] of [
    [['B', 'A', 'D'], { D: 5n }],
    [['B', 'A'], { A: 5n }],
  ] as const) {
    const { asking, paid } = await shortOfMoney(t, BUSY_AT.PRICE, times, [
      ...sellers,
    ]);
    if (sellers.length === 2)
      await assert.rejects(asking, InsufficientWalletBalanceError);
    else assert.equal((await asking).result, ANSWER);
    assert.deepEqual(paid, sellers.slice(0, sellers.length - 1));
  }
});

void test('a buyer goes back to the seller that holds its deposit at the price that seller already gave', async (t) => {
  const { asking, paid } = await shortOfMoney(
    t,
    BUSY_AT.QUESTION,
    { A: 5n, D: 6n },
    ['A', 'B', 'D'],
  );
  assert.equal((await asking).result, ANSWER);
  assert.deepEqual(paid, ['A', 'B', 'A']);
});
