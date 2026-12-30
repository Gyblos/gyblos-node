import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BATCH_QUESTION_STATE } from '@gyblos/payments-upto/batch-session';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'F05 a slow terminal consumer keeps its own signed bill while newer approvals compact the journal',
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
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
    });
    const { keepWhole } = BATCH_QUESTION_STATE;
    const ready = batchDeferred<void>();
    const resume = batchDeferred<void>();
    t.after(async () => {
      Object.assign(BATCH_QUESTION_STATE, { keepWhole });
      resume.resolve();
      await pool.close();
      await f.close();
    });
    Object.assign(BATCH_QUESTION_STATE, { keepWhole: 1 });
    const first = await offers.quote(1, { blockWindow: width });
    const next = await offers.quote(2, { blockWindow: width });
    let text = '';
    const slow = pool.execute(first, offers.input, t.signal, async (delta) => {
      text += delta;
      if (text === BLOCK_TEXT) {
        ready.resolve();
        await resume.promise;
      }
    });
    try {
      await Promise.race([slow, ready.promise]);
      assert.equal(f.a.seller().snapshot().cumulativeAtomic, '80');
      const fast = await pool.execute(next, offers.input, t.signal);
      assert.equal(fast.approval.approvedAtomic, '80');
      assert.equal(fast.approval.cumulativeAtomic, '160');
    } finally {
      resume.resolve();
    }
    const completed = await slow;
    assert.equal(completed.approval.approvedAtomic, '80');
    assert.equal(completed.approval.cumulativeAtomic, '80');
    assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);
