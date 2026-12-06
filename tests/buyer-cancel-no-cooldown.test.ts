import assert from 'node:assert/strict';
import test from 'node:test';

import {
  selectVerifiedBuyerQuote,
  type BuyerControlClient,
} from '@gyblos/buyer/selection';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';

import { selectionFixture } from './support/buyer-selection';

void test('a cancelled snapshot fetch records no cooldown and no failure for the pinned seller', async (t) => {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const pinned = run.config.sellers[0]!.nodeId;
  const config = { ...run.config, pinnedNodeId: pinned };
  const failures: SellerFailure[] = [];
  const controller = new AbortController();
  const dependencies = {
    ...run.dependencies,
    snapshotMs: 10_000,
    onSellerFailure: (failure: SellerFailure) => {
      failures.push(failure);
    },
    connect: () =>
      new Promise<BuyerControlClient>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(controller.signal.reason),
          { once: true },
        );
      }),
  };
  setTimeout(() => controller.abort(new Error('synthetic cancellation')), 50);
  const result = await selectVerifiedBuyerQuote(
    config,
    dependencies,
    controller.signal,
  );
  assert.equal(result.ok, false);
  assert.equal(run.dependencies.stats.get(pinned)?.cooldownUntil ?? null, null);
  assert.deepEqual(failures, []);
});

void test('a genuine snapshot failure still cools the pinned seller down', async (t) => {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const pinned = run.config.sellers[0]!.nodeId;
  const config = { ...run.config, pinnedNodeId: pinned };
  const failures: SellerFailure[] = [];
  const dependencies = {
    ...run.dependencies,
    snapshotMs: 10_000,
    onSellerFailure: (failure: SellerFailure) => {
      failures.push(failure);
    },
    connect: () => Promise.reject(new Error('synthetic connect failure')),
  };
  const result = await selectVerifiedBuyerQuote(config, dependencies);
  assert.equal(result.ok, false);
  assert.equal(result.code, SELLER_SELECTION_CODES.PINNED_REJECTED);
  assert.ok(
    (run.dependencies.stats.get(pinned)?.cooldownUntil ?? 0) >
      (run.dependencies.now?.() ?? Date.now()),
  );
  assert.equal(failures.length, 1);
});
