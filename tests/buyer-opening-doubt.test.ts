import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { openingChannels } from '@gyblos/buyer/opening-channels';
import * as retiring from '@gyblos/buyer/session-retirement';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { market, none, POOL, run } from './support/session-retirement';

function poolHome(t: TestContext, home: string) {
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  });
}

async function firstQuestionCut(t: TestContext) {
  const fixture = await multisellerLoopback();
  poolHome(t, join(fixture.a.root, 'multi'));
  const buyer = createBuyerSessionPool(fixture.options);
  const seller = fixture.a.seller();
  const finish = seller.finish.bind(seller);
  const held = batchDeferred<void>();
  t.after(async () => {
    held.resolve();
    await buyer.close();
    await fixture.close();
  });
  const cut = new AbortController();
  t.mock.method(
    seller,
    'finish',
    async (...charge: Parameters<typeof finish>) => {
      cut.abort();
      await held.promise;
      return finish(...charge);
    },
  );
  const [offer] = fixture.offers;
  assert.ok(offer);
  await assert.rejects(
    buyer.execute(await offer.quote(1), offer.input, cut.signal),
  );
  return { buyer, sellerNodeId: fixture.a.terms.sellerNodeId };
}

void test('a first question with an uncertain payment never takes the questions of another seller', async (t) => {
  const { buyer, sellerNodeId } = await firstQuestionCut(t);
  assert.deepEqual(await buyer.doubtful(), [sellerNodeId]);
  const state: retiring.RetirementState = {
    opening: () => openingChannels(buyer.doubtful),
  };
  const { ports } = await market(['A', sellerNodeId], { refused: [] });
  const pool = retiring.channels(state, async () => undefined);
  const paid: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route({
      ...ports,
      async paid(winner, ...rest) {
        paid.push(winner.nodeId);
        if (pool.idleSellers(winner.quote.offer.requestId))
          throw new InsufficientWalletBalanceError({
            required_atomic: '1000000',
            balance_atomic: '1',
            network: 'network',
            mint: 'mint',
            deposit_address: 'buyer',
          });
        return ports.paid(winner, ...rest);
      },
    });
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A']);
});
