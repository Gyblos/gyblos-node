import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  retiredLegacyTotal,
} from '@gyblos/payments-upto/batch-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { validatorChannel } from './channel-validator';

void test(
  'C02 cold pool cancels one pending deposit response under 99 competing requests on the local validator',
  { timeout: 150000 },
  async (t) => {
    const width = 2;
    const f = await validatorChannel(
      t,
      '12'.repeat(32),
      '34'.repeat(32),
      true,
      width,
      { cold: true },
    );
    const { terms } = f;
    const now = () => terms.expiresAt - 3600000;
    const offers = await batchOfferFixture(terms, f.owner, now, width);
    configureBlockEngine(offers);
    const seller = f.seller();
    const wire = await batchLoopback(
      createSellerBatchSession({
        session: seller,
        terms,
        offers: () => [offers.live],
        now,
        blockTargetTokens: 2,
      }),
      terms,
      true,
    );
    const paths = batchPoolPathsIn({ GYBLOS_HOME: join(f.root, 'portfolio') });
    const inspect = () => inspectBatchPool(paths);
    let creates = 0;
    const pool = createBuyerSessionPool({
      endpoint: wire.endpoint,
      destination: () => wire.destination,
      now,
      policy: {
        depositAtomic: terms.depositAtomic,
        lifetimeMs: 3600000,
        withdrawDelaySeconds: 900,
      },
      meter: blockTestMeter,
      openingSupportsBlocks: true,
      inspect,
      retiredTotals: () => retiredLegacyTotal(paths),
      pool: () =>
        openBatchBuyerPool({
          paths,
          now,
          maxInFlight: width,
          backend: async (child) => ({
            inspect: () => inspectBatchSession(child),
            observe: f.observe,
            create: async (binding) => {
              creates++;
              assert.ok(
                binding.expiresAt === terms.expiresAt &&
                  binding.treasury === terms.treasury,
              );
              return createBatchBuyer({
                ...f.buyerOptions,
                terms: binding,
                paths: child,
              });
            },
          }),
        }),
      unresolved: async () => false,
      verify: async () => {},
    });
    const release = batchDeferred<void>();
    const ready = batchDeferred<void>();
    const stop = new AbortController();
    t.after(async () => {
      release.resolve();
      stop.abort();
      await pool.close();
      await wire.close();
    });
    const original = seller.open.bind(seller);
    const gate = t.mock.method(
      seller,
      'open',
      async (...args: Parameters<typeof original>) => {
        const result = await original(...args);
        ready.resolve();
        await release.promise;
        return result;
      },
    );
    const quotes = await Promise.all(
      Array.from({ length: 100 }, (_, i) => offers.quote(i + 1)),
    );
    for (const quote of quotes)
      assert.equal(quote.offer.blockWindow, f.sellerOptions.maxInFlight);
    assert.equal(await f.balance(terms.buyer), 2000000n);
    const first = pool.execute(quotes[0]!, offers.input, stop.signal);
    const cancelled = assert.rejects(first, () => stop.signal.aborted);
    await Promise.race([first, ready.promise]);
    const rows = await inspect();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.requestId, quotes[0]!.offer.requestId);
    const id = seller.snapshot().channelId;
    assert.equal(rows[0]?.stored?.snapshot.channelId, id);
    assert.equal(rows[0]?.stored?.blockWindow, width);
    const cancelWait = new AbortController();
    const others = Promise.allSettled(
      quotes
        .slice(1)
        .map((quote, i) =>
          pool.execute(
            quote,
            offers.input,
            i < 3 ? t.signal : cancelWait.signal,
          ),
        ),
    );
    cancelWait.abort();
    assert.equal(gate.mock.callCount(), 1);
    gate.mock.restore();
    assert.equal(creates, 1);
    assert.equal(offers.generations(), 0);
    assert.equal(await f.balance(terms.buyer), 1000000n);
    stop.abort();
    release.resolve();
    await cancelled;
    const outcomes = await others;
    assert.ok(
      outcomes
        .slice(0, 3)
        .every(
          (row) =>
            row.status === 'fulfilled' &&
            row.value.approval.approvedAtomic === '80',
        ),
    );
    assert.ok(
      outcomes
        .slice(3)
        .every(
          (row) =>
            row.status === 'rejected' &&
            row.reason === cancelWait.signal.reason,
        ),
    );
    assert.equal(offers.generations(), 3);
    assert.equal(creates, 1);
    assert.equal(seller.snapshot().channelId, id);
    assert.equal(await f.balance(terms.buyer), 1000000n);
    const closed = await seller.close();
    assert.equal(closed.chargedAtomic, '240');
    assert.equal(closed.refundedAtomic, '999760');
  },
);
