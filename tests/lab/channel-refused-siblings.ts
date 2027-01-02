import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from '../support/batch-deferred';
import { within } from '../support/native-fixture';
import { launch } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const timeout = 180000;
const input = {
  messages: [
    {
      role: FREE_CHAT_ROLES.USER,
      content:
        'Write the word blue 200 times separated by single spaces. No introduction or punctuation.',
    },
  ],
  maxTokens: 96,
};
for (const ollama of [false, true]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  void test(
    'H60 three concurrent refusals leave a live sibling undisturbed on ' + name,
    { timeout },
    async (t) => {
      const engine = await launch(t, ollama, { slots: 4, timeoutMs: timeout });
      const { buyer, f, offers, quote, closeTransport } = await qwenChannel(
        t,
        engine,
        500,
        { requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow },
      );
      const channel = f.buyer.snapshot().channelId;
      assert.ok(channel);
      const started = batchDeferred<void>();
      const resume = batchDeferred<void>();
      offers.generate(async (args) => {
        started.resolve();
        await resume.promise;
        return engine.generate(args);
      });
      const first = await quote(1, input.maxTokens);
      const sibling = buyer.execute(first, input, t.signal);
      try {
        await within(started.promise, 15000);
        const pending = await Promise.all(
          [2, 3, 4].map((id) => quote(id, input.maxTokens)),
        );
        const held = batchDeferred<void>();
        const begin = f.buyer.beginBlocks.bind(f.buyer);
        let count = 0;
        const hook = t.mock.method(
          f.buyer,
          'beginBlocks',
          async (...args: Parameters<typeof begin>) => {
            const grant = await begin(...args);
            if (++count === pending.length) {
              offers.busy(true);
              held.resolve();
            }
            await within(held.promise, 15000);
            return grant;
          },
        );
        const replies = await Promise.allSettled(
          pending.map((q) => buyer.execute(q, input, t.signal)),
        );
        hook.mock.restore();
        assert.equal(count, 3);
        assert.equal(offers.generations(), 1);
        for (const side of [f.buyer, f.seller()]) {
          const snapshot = side.snapshot();
          assert.equal(snapshot.channelId, channel);
          assert.equal(snapshot.reservedAtomic, first.offer.maxAtomic);
          assert.equal(snapshot.cumulativeAtomic, '0');
        }
        for (const paths of [f.buyerOptions.paths, f.sellerOptions.paths]) {
          const state = await inspectBatchSession(paths);
          assert.ok(state?.pendingRequestId === first.offer.requestId);
        }
        for (const result of replies) {
          assert.equal(result.status, 'rejected');
          assert.ok(result.reason instanceof UnsentSellerBusyError);
        }
        for (const q of pending)
          assert.equal(f.buyer.acceptedBill?.(q.offer.requestId), undefined);
      } finally {
        offers.busy(false);
        resume.resolve();
        await Promise.allSettled([sibling]);
      }
      await sibling;
      const next = await quote(5, input.maxTokens);
      await buyer.execute(next, input, t.signal);
      for (const q of [first, next])
        assert.equal(
          f.buyer.acceptedBill?.(q.offer.requestId)?.chargedAtomic,
          '1016',
        );
      assert.equal(offers.generations(), 2);
      await buyer.disconnect();
      await buyer.settled();
      await closeTransport();
      await f.buyer.dispose();
      await f.seller().dispose();
      const local = await createBatchBuyer(f.buyerOptions);
      t.after(() => local.dispose());
      const peer = await createBatchSeller(f.sellerOptions);
      t.after(() => peer.dispose());
      for (const side of [local, peer]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.state, SESSION_STATES.OPEN);
        assert.equal(snapshot.channelId, channel);
        assert.equal(snapshot.reservedAtomic, '0');
        assert.equal(snapshot.cumulativeAtomic, '2032');
      }
      const closed = await peer.close();
      assert.equal(closed.chargedAtomic, '2032');
      assert.equal(closed.refundedAtomic, '997968');
      assert.equal(
        (await local.reconcile(f.observe))?.transaction,
        closed.transaction,
      );
      assert.equal(await f.balance(f.terms.buyer), 1997968n);
      t.diagnostic(
        'Two generated, three declined. Accepted 2032, refunded 997968.',
      );
    },
  );
}
