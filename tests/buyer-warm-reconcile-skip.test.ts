import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

async function warmRequests(current: boolean | undefined) {
  const fixture = await multisellerLoopback();
  const seller = fixture.a.terms.sellerNodeId;
  const asked: string[] = [];
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    ...(current !== undefined && {
      channelCurrent: async (quote) => {
        asked.push(quote.offer.nodeId);
        return current;
      },
    }),
  });
  try {
    const offer = fixture.offers[0]!;
    await buyer.execute(
      await offer.quote(1),
      offer.input,
      AbortSignal.timeout(30_000),
    );
    const before = fixture.observations.get(seller) ?? 0;
    await buyer.execute(
      await offer.quote(2),
      offer.input,
      AbortSignal.timeout(30_000),
    );
    return {
      reads: (fixture.observations.get(seller) ?? 0) - before,
      asked,
      seller,
    };
  } finally {
    await buyer.close();
    await fixture.close();
  }
}

void test('a warm request skips the settlement read before dispatch only while the buyer reports a fresh channel status', async () => {
  const fresh = await warmRequests(true);
  assert.equal(fresh.reads, 0);
  assert.deepEqual(fresh.asked, [fresh.seller]);
  const stale = await warmRequests(false);
  assert.ok(stale.reads > 0);
  assert.ok((await warmRequests(undefined)).reads > 0);
});
