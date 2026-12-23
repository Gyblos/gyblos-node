import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { listingRenewal, relisting } from '@gyblos/buyer/listing-renewal';
import { paidRequote, requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved } from './support/requote-fixtures';

const BUSY_ASKS = 4;

async function endedWhileOpening(
  t: TestContext,
  routing?: Parameters<typeof parseBuyerRoutingPolicy>[0],
  signal = new AbortController().signal,
  onPause: () => void = () => {},
) {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const { nodeId } = first.offer;
  const waiting: boolean[] = [];
  let clock = 0;
  let asks = 0;
  const renewal = listingRenewal(
    1,
    busyWait(parseBuyerRoutingPolicy(routing), {
      now: () => clock,
      pause: async (ms, current) => {
        clock += ms;
        onPause();
        current.throwIfAborted();
      },
    }),
    { sellerWait: (value) => waiting.push(value) },
  );
  const select = relisting(renewal, async () => {
    if (++asks <= BUSY_ASKS) throw new UnsentSellerBusyError(nodeId, true);
    return { nodeId, quote: await f.quote(2) };
  });
  const sent: boolean[] = [];
  const asking = requotedPaidAttempt(
    async (_winner, requoted) => {
      sent.push(requoted);
      if (!requoted)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      return 'answered';
    },
    { nodeId, quote: first },
    paidRequote(select, signal, false, noUnresolved),
  );
  return { asking, sent, waiting, asks: () => asks };
}

void test('a price that ends while the channel opens is asked for again until the full seller has a place', async (t) => {
  const buyer = await endedWhileOpening(t);
  assert.equal(await buyer.asking, 'answered');
  assert.deepEqual(buyer.sent, [false, true]);
  assert.equal(buyer.asks(), BUSY_ASKS + 1);
  assert.equal(buyer.waiting.length, 2 * BUSY_ASKS);
  assert.equal(buyer.waiting.at(-1), false);
});

void test('cancelling ends the wait for a new price at once', async (t) => {
  const caller = new AbortController();
  const buyer = await endedWhileOpening(t, undefined, caller.signal, () =>
    caller.abort(new Error('left')),
  );
  await assert.rejects(buyer.asking, /left/);
  assert.equal(buyer.asks(), 1);
  assert.deepEqual(buyer.sent, [false]);
  assert.deepEqual(buyer.waiting, [true, false]);
});

void test('a buyer set to refuse busy sellers does not wait for a new price', async (t) => {
  const buyer = await endedWhileOpening(t, {
    onBusy: BUYER_BUSY_POLICIES.REJECT,
  });
  await assert.rejects(buyer.asking, ExpiredFundedQuoteError);
  assert.equal(buyer.asks(), 1);
});
