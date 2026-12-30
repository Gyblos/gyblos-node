import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'C02 the whole live window must belong to the caller before a third admission',
  { timeout: 30000 },
  async (t) => {
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      4,
    );
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    const resume = batchDeferred<void>();
    const started = batchDeferred<void>();
    t.after(async () => {
      resume.resolve();
      await pool.close();
      await f.close();
    });
    await pool.execute(await offers.quote(1), offers.input, t.signal);
    const a = await offers.quote(2);
    const first = pool.execute(a, offers.input, t.signal, async () => {
      started.resolve();
      await resume.promise;
    });
    try {
      await Promise.race([started.promise, first]);
      const { terms } = f.a;
      const eligibility = (owned: boolean, onlyRoot = false) =>
        paidChannelEligibility(
          { GYBLOS_HOME: join(f.a.root, 'multi') },
          {
            payer: terms.buyer,
            network: terms.network,
            mint: terms.mint,
            nodeId: terms.sellerNodeId,
            owner: terms.owner,
            activeRequest: onlyRoot
              ? (id) => id === a.offer.requestId
              : owned
                ? pool.ownsRequest
                : undefined,
          },
          f.a.now,
          async () => SESSION_STATES.OPEN,
          t.signal,
        );
      assert.equal(
        (await eligibility(false)).blocker,
        SESSION_CODES.STATUS_UNKNOWN,
      );
      assert.equal((await eligibility(true)).blocker, null);
      const secondStarted = batchDeferred<void>();
      const second = pool.execute(
        await offers.quote(3),
        offers.input,
        t.signal,
        async () => {
          secondStarted.resolve();
          await resume.promise;
        },
      );
      try {
        await Promise.race([secondStarted.promise, second]);
        assert.equal(
          (await eligibility(false)).blocker,
          SESSION_CODES.STATUS_UNKNOWN,
        );
        assert.equal(
          (await eligibility(true, true)).blocker,
          SESSION_CODES.STATUS_UNKNOWN,
        );
        assert.equal((await eligibility(true)).blocker, null);
      } finally {
        resume.resolve();
        await second;
      }
    } finally {
      resume.resolve();
      await first;
    }
    assert.equal((await f.options.inspect())[0]?.requestId, null);
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);
