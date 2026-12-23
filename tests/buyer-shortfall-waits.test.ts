import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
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

async function shortOfMoney(t: TestContext, busyAt: string) {
  const { quote } = await batchQuote();
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const paid: string[] = [];
  let priced = busyAt === BUSY_AT.QUESTION;
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    relist: async () => {
      if (busyAt !== BUSY_AT.PRICE || priced) return false;
      priced = true;
      return true;
    },
    async select(excluded, _signal, policy) {
      const nodeId =
        policy.pinnedNodeId ??
        (priced ? ['A', 'B'] : ['B']).find((id) => !excluded.has(id));
      if (!nodeId || excluded.has(nodeId) || (nodeId === 'A' && !priced))
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return { nodeId, quote };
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
  const routed = retiring
    .refusals(
      {},
      {
        ...POOL,
        sawBusy: (nodeId) => busyAt === BUSY_AT.PRICE && nodeId === 'A',
      },
      async () => ['A'],
      none,
    )
    .route(ports);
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

void test('a buyer whose deposit is with a seller that is not busy hears that the wallet cannot pay another', async (t) => {
  const { asking, paid } = await shortOfMoney(t, BUSY_AT.NEVER);
  await assert.rejects(asking, InsufficientWalletBalanceError);
  assert.deepEqual(paid, ['B']);
});
