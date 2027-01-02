import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { EngineInput } from '@gyblos/protocol/engine';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  BLOCK_TEXT,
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
    const { engine } = offers.live;
    const generate = engine.generate.bind(engine);
    t.mock.method(engine, 'generate', async (input: EngineInput) => {
      const result = await generate(input);
      await resume.promise;
      return result;
    });
    let firstText = '';
    let secondText = '';
    const a = await offers.quote(2);
    const first = pool.execute(a, offers.input, t.signal, async (text) => {
      firstText += text;
      started.resolve();
    });
    try {
      await Promise.race([started.promise, first]);
      const { terms } = f.a;
      const eligibility = (
        activeRequest?: Parameters<
          typeof paidChannelEligibility
        >[1]['activeRequest'],
        observe: Parameters<typeof paidChannelEligibility>[3] = async () =>
          SESSION_STATES.OPEN,
      ) =>
        paidChannelEligibility(
          { GYBLOS_HOME: join(f.a.root, 'multi') },
          {
            payer: terms.buyer,
            network: terms.network,
            mint: terms.mint,
            nodeId: terms.sellerNodeId,
            owner: terms.owner,
            activeRequest,
          },
          f.a.now,
          observe,
          t.signal,
        );
      assert.equal((await eligibility()).blocker, SESSION_CODES.STATUS_UNKNOWN);
      assert.equal((await eligibility(pool.ownsRequest)).blocker, null);
      const secondStarted = batchDeferred<void>();
      const second = pool.execute(
        await offers.quote(3),
        offers.input,
        t.signal,
        async (text) => {
          secondText += text;
          secondStarted.resolve();
        },
      );
      try {
        await Promise.race([secondStarted.promise, second]);
        assert.equal(
          (await eligibility()).blocker,
          SESSION_CODES.STATUS_UNKNOWN,
        );
        assert.equal(
          (await eligibility((id) => id === a.offer.requestId)).blocker,
          SESSION_CODES.STATUS_UNKNOWN,
        );
        assert.equal((await eligibility(pool.ownsRequest)).blocker, null);
        let siblingChecks = 0;
        let observations = 0;
        const ready = await eligibility(
          (id, seller) =>
            pool.ownsRequest(id, seller) &&
            (id === a.offer.requestId || ++siblingChecks > 2),
          async () => {
            if (++observations === 1) throw new Error('Transient read failure');
            return SESSION_STATES.OPEN;
          },
        );
        assert.equal(ready.blocker, null);
        assert.equal(observations, 2);
      } finally {
        resume.resolve();
        await second;
      }
    } finally {
      resume.resolve();
      await first;
    }
    assert.equal(firstText, BLOCK_TEXT);
    assert.equal(secondText, BLOCK_TEXT);
    assert.equal((await f.options.inspect())[0]?.requestId, null);
    assert.deepEqual(f.a.calls, ['deposit']);
  },
);
