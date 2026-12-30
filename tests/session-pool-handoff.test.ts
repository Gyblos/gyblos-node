import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

for (const late of [false, true])
  void test(
    'an admitted group keeps the window after the first answer ends during authorization, late arrival=' +
      String(late),
    { timeout: 30000 },
    async (t) => {
      const width = 4;
      const f = await multisellerLoopback(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        width,
      );
      const held = batchDeferred<void>();
      const release = batchDeferred<void>();
      let close: (() => Promise<void>) | undefined;
      t.after(async () => {
        held.resolve();
        release.resolve();
        try {
          await close?.();
        } finally {
          await f.close();
        }
      });
      const offers = f.offers[0]!;
      configureBlockEngine(offers);
      const quote = (id: number) => offers.quote(id, { blockWindow: width });
      const first = await quote(2);
      const pending = await Promise.all((late ? [3] : [3, 4, 5]).map(quote));
      const later = await Promise.all((late ? [4, 5] : []).map(quote));
      const blocked = new Set(pending.map(({ offer }) => offer.requestId));
      const pool = createBuyerSessionPool({
        ...f.options,
        meter: blockTestMeter,
        openingSupportsBlocks: true,
        queueWhenFull: true,
        authorizeRequest: async ({ offer }) => {
          if (blocked.delete(offer.requestId)) {
            if (!blocked.size) held.resolve();
            await release.promise;
          }
          return undefined;
        },
      });
      close = pool.close;
      const ask = (q: typeof first) => pool.execute(q, offers.input, t.signal);
      await ask(await quote(1));
      const root = pool.execute(
        first,
        offers.input,
        t.signal,
        () => held.promise,
      );
      const children = Promise.allSettled(pending.map(ask));
      await root;
      assert.equal(
        (await f.options.inspect())[0]?.requestId,
        first.offer.requestId,
      );
      const arrivals = Promise.allSettled(later.map(ask));
      release.resolve();
      for (const result of [...(await children), ...(await arrivals)]) {
        if (result.status === 'rejected') throw result.reason;
        assert.equal(result.value.approval.approvedAtomic, '80');
      }
      assert.equal((await f.options.inspect())[0]?.requestId, null);
      assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
      assert.equal(f.a.seller().snapshot().cumulativeAtomic, '400');
      assert.deepEqual(f.a.calls, ['deposit']);
    },
  );
