import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';

import { selectionFixture } from './support/buyer-selection';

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
  const dependencies = {
    ...run.dependencies,
    snapshots,
    snapshotMs: 300,
    connect: async () => run.client,
  };
  const nodeId = run.config.sellers[0]!.nodeId;
  assert.equal(
    (await selectVerifiedBuyerQuote(run.config, dependencies)).ok,
    true,
  );
  snapshots.retire(nodeId, delay(closingMs));
  return {
    pinned: () =>
      selectVerifiedBuyerQuote(
        { ...run.config, pinnedNodeId: nodeId },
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
