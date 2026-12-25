import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { ERROR_DIAGNOSTICS } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';

import { selectionFixture } from './support/buyer-selection';
import { listing, renewalRig } from './support/renewal-rig';

async function isolatedHome(context: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'buyer-retiring-'));
  const originalHome = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(directory, 'product');
  context.after(async () => {
    if (originalHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = originalHome;
    await rm(directory, { recursive: true, force: true });
  });
}

async function retiringSeller(context: test.TestContext, closingMs: number) {
  await isolatedHome(context);
  const run = await selectionFixture();
  context.after(() => run.wire.close());
  const snapshots = createSnapshotCache();
  const failures: unknown[] = [];
  const dependencies = {
    ...run.dependencies,
    snapshots,
    snapshotMs: 300,
    connect: async () => run.client,
    verifyIdentity: async (_seller: unknown, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return true;
    },
    onSellerFailure: (failure: unknown) => {
      failures.push(failure);
    },
  };
  const nodeId = run.config.sellers[0]!.nodeId;
  assert.equal(
    (await selectVerifiedBuyerQuote(run.config, dependencies)).ok,
    true,
  );
  const closing = delay(closingMs);
  snapshots.retire(nodeId, closing);
  return {
    failures,
    closing,
    closeAgain: (ms: number) => snapshots.retire(nodeId, delay(ms)),
    unpinned: () => selectVerifiedBuyerQuote(run.config, dependencies),
    pinned: () =>
      selectVerifiedBuyerQuote(
        { ...run.config, pinnedNodeId: nodeId },
        dependencies,
      ),
    awaited: () =>
      selectVerifiedBuyerQuote(
        { ...run.config, awaitClosed: true },
        dependencies,
      ),
  };
}

void test('a pinned seller whose earlier connection is still closing is selected once it closes', async (context) => {
  const seller = await retiringSeller(context, 50);
  assert.equal((await seller.pinned()).ok, true);
});

void test('a pinned seller whose earlier connection outlasts the snapshot deadline is still refused', async (context) => {
  const seller = await retiringSeller(context, 2000);
  assert.equal((await seller.pinned()).ok, false);
});

void test('a pinned seller whose earlier connection outlasts the snapshot deadline is not put in cooldown', async (context) => {
  const seller = await retiringSeller(context, 600);
  assert.equal((await seller.pinned()).ok, false);
  assert.deepEqual(seller.failures, []);
  await seller.closing;
  assert.equal((await seller.unpinned()).ok, true);
});

void test('a pinned seller waits for a second close that starts while it waits for the first', async (context) => {
  const seller = await retiringSeller(context, 50);
  setTimeout(() => seller.closeAgain(150), 20);
  assert.equal((await seller.pinned()).ok, true);
});

void test('a free seller asked in place of a refused one is selected once its earlier connection closes', async (context) => {
  const seller = await retiringSeller(context, 50);
  assert.equal((await seller.unpinned()).ok, false);
  assert.equal((await seller.awaited()).ok, true);
});

void test('a free seller whose earlier connection outlasts the deadline is reported, without a cooldown', async (context) => {
  const seller = await retiringSeller(context, 600);
  assert.equal((await seller.awaited()).ok, false);
  assert.partialDeepStrictEqual(seller.failures, [
    { code: ERROR_DIAGNOSTICS.TIMEOUT },
  ]);
  await seller.closing;
  assert.equal((await seller.unpinned()).ok, true);
});

void test('the route of a question reaches the seller choice that waits for a closing connection', async (context) => {
  const rig = await renewalRig(
    context,
    (run) => [listing(run)],
    undefined,
    true,
  );
  const { nodeId } = rig.run.catalog;
  const snapshots = createSnapshotCache();
  assert.equal((await rig.select(undefined, { snapshots })).nodeId, nodeId);
  let close!: () => void;
  snapshots.retire(
    nodeId,
    new Promise<void>((resolve) => {
      close = resolve;
    }),
  );
  const closing: typeof snapshots = {
    ...snapshots,
    settled(...asked) {
      close();
      return snapshots.settled(...asked);
    },
  };
  await assert.rejects(
    rig.select(undefined, { snapshots: closing }),
    FreeSelectionFailure,
  );
  const route = { awaitClosed: true } as const;
  const found = await rig.select(undefined, { snapshots: closing, route });
  assert.equal(found.nodeId, nodeId);
});
