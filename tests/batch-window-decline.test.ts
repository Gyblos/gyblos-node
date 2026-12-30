import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { within } from './support/test-deadline';

for (const mismatch of [false, true])
  void test(
    mismatch
      ? 'H150 a stale refusal cannot use a refreshed release for another digest'
      : 'H150 a healthy sibling may finish after refusal proof and before its durable write',
    async (t) => {
      const f = await blockProduct({ maxInFlight: 3 });
      t.after(f.close);
      const { buyer } = f.f;
      const seller = f.f.seller();
      await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
      const sibling = f.f.request(8, '137');
      await buyer.beginBlocks(sibling);
      await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
      const quote = await f.offers.quote(2);
      const { releaseDeclined } = buyer;
      assert.ok(releaseDeclined);
      const reading = batchDeferred<void>();
      const resume = batchDeferred<void>();
      let paused = false;
      buyer.releaseDeclined = async (...args) => {
        if (!paused && args[1].requestId === quote.offer.requestId) {
          paused = true;
          assert.equal(args[3]?.reservedAtomic, '137');
          reading.resolve();
          await resume.promise;
        }
        await releaseDeclined(...args);
      };
      const generate = t.mock.method(
        f.offers.live.engine,
        'generate',
        async () => {
          throw new Error('synthetic engine failure');
        },
      );
      const refusal = assert.rejects(
        f.buyer.execute(quote, f.offers.input, t.signal),
      );
      try {
        await within(Promise.race([reading.promise, refusal]));
        assert.equal(paused, true);
        assert.equal(generate.mock.callCount(), 1);
        generate.mock.restore();
        const next = await f.buyer.execute(
          await f.offers.quote(3),
          f.offers.input,
          t.signal,
        );
        assert.equal(next.text, BLOCK_TEXT);
        if (mismatch)
          seller.absentRequest = () => ({
            releasedDigest: sibling.requestDigest,
          });
      } finally {
        resume.resolve();
        await refusal;
      }
      assert.equal(seller.snapshot().reservedAtomic, '137');
      assert.equal(buyer.snapshot().cumulativeAtomic, '160');
      assert.equal(buyer.snapshot().reservedAtomic, mismatch ? '337' : '137');
      assert.equal(f.offers.generations(), 2);
      assert.deepEqual(f.f.calls, ['deposit']);
    },
  );

for (const incomplete of [false, true])
  void test(
    incomplete
      ? 'H150 two unsigned failures cannot free either hold with only one matching proof'
      : 'H150 concurrent unsigned failures release exactly their proven holds and retain a sibling',
    async (t) => {
      const f = await blockProduct({ maxInFlight: 3 });
      t.after(f.close);
      const { buyer } = f.f;
      const seller = f.f.seller();
      await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
      const sibling = f.f.request(8, '137');
      await buyer.beginBlocks(sibling);
      await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
      const quotes = await Promise.all([2, 3].map((i) => f.offers.quote(i)));
      const { releaseUnbilled, absentRequest } = seller;
      assert.ok(releaseUnbilled);
      assert.ok(absentRequest);
      const ready = batchDeferred<void>();
      let released = 0;
      seller.releaseUnbilled = async (id) => {
        const answer = await releaseUnbilled(id);
        if (answer && ++released === 2) ready.resolve();
        await within(ready.promise);
        return answer;
      };
      if (incomplete)
        seller.absentRequest = (id) =>
          id === quotes[1]!.offer.requestId
            ? { releasedDigest: sibling.requestDigest }
            : absentRequest(id);
      const generate = t.mock.method(
        f.offers.live.engine,
        'generate',
        async () => {
          throw new Error('synthetic engine failure');
        },
      );
      await Promise.all(
        quotes.map((q) =>
          assert.rejects(f.buyer.execute(q, f.offers.input, t.signal)),
        ),
      );
      assert.equal(released, 2);
      assert.equal(generate.mock.callCount(), 2);
      assert.equal(seller.snapshot().reservedAtomic, '137');
      assert.equal(buyer.snapshot().cumulativeAtomic, '80');
      assert.equal(buyer.snapshot().reservedAtomic, incomplete ? '537' : '137');
      if (!incomplete) {
        generate.mock.restore();
        await f.buyer.execute(
          await f.offers.quote(4),
          f.offers.input,
          t.signal,
        );
        assert.deepEqual(buyer.snapshot(), seller.snapshot());
        assert.equal(buyer.snapshot().cumulativeAtomic, '160');
      }
      assert.deepEqual(f.f.calls, ['deposit']);
    },
  );

for (const permanent of [false, true])
  void test(
    permanent
      ? 'H150 an interrupted call retains its hold under persistent cumulative drift'
      : 'H150 an interrupted call can refresh its named proof when a sibling moved the cumulative',
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2 });
      t.after(f.close);
      await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
      const { buyer } = f.f;
      const seller = f.f.seller();
      const { absentRequest } = seller;
      assert.ok(absentRequest);
      let replies = 0;
      let drift = false;
      seller.absentRequest = (id) => {
        drift = ++replies === 1 || permanent;
        return absentRequest(id);
      };
      const snapshot = seller.snapshot.bind(seller);
      seller.snapshot = () => {
        if (!drift) return snapshot();
        drift = false;
        return { ...snapshot(), cumulativeAtomic: '0' };
      };
      const generate = t.mock.method(
        f.offers.live.engine,
        'generate',
        async () => {
          throw new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT);
        },
      );
      await assert.rejects(
        f.buyer.execute(await f.offers.quote(2), f.offers.input, t.signal),
      );
      assert.equal(generate.mock.callCount(), 1);
      assert.equal(buyer.snapshot().cumulativeAtomic, '80');
      assert.equal(snapshot().reservedAtomic, '0');
      assert.equal(buyer.snapshot().reservedAtomic, permanent ? '200' : '0');
      assert.ok(
        replies > 1 &&
          replies <= 1 + BATCH_SESSION_DEFAULTS.sellerProofAttempts,
      );
      assert.deepEqual(f.f.calls, ['deposit']);
    },
  );
