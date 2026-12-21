import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { SELLER_READINESS } from '@gyblos/config';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  let staleCatalogs = 0;
  let connects = 0;
  const pauses: number[] = [];
  let cancelOnPause: (() => void) | undefined;
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    pause: async (ms: number, signal?: AbortSignal) => {
      pauses.push(ms);
      cancelOnPause?.();
      if (signal?.aborted) throw signal.reason;
    },
    connect: async () => {
      connects++;
      const client = createBuyerControlClient(
        { ...run.wire.transport, remoteNodeId: run.catalog.nodeId },
        { ...run.trust(), now: run.context.now },
      );
      const catalog = client.getCatalog.bind(client);
      return Object.assign(client, {
        getCatalog: (...args: Parameters<typeof catalog>) => {
          if (staleCatalogs > 0) {
            staleCatalogs--;
            throw new SellerRefusal(CONTROL_CODES.STALE);
          }
          return catalog(...args);
        },
      });
    },
  };
  return {
    run,
    select: (signal?: AbortSignal) => {
      dependencies.stats.clear();
      return selectVerifiedBuyerQuote(run.config, dependencies, signal);
    },
    staleCatalogs: (count: number) => {
      staleCatalogs = count;
    },
    connects: () => connects,
    pauses: () => pauses,
    cancelOnPause: (cancel: () => void) => {
      cancelOnPause = cancel;
    },
    failures: () =>
      dependencies.stats.get(run.config.sellers[0]!.nodeId)?.failures ?? 0,
  };
}

void test('a catalog renewed before the first retry resumes after one short wait', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1);
  assert.equal((await host.select()).ok, true);
  assert.deepEqual(host.pauses(), [BUYER_SELECTION.renewalWaitsMs[0]]);
  assert.equal(host.connects(), 2);
  assert.equal(host.failures(), 0);
});

void test('a catalog still stale after one short wait resumes on the next retry', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(2);
  assert.equal((await host.select()).ok, true);
  assert.deepEqual(host.pauses(), BUYER_SELECTION.renewalWaitsMs.slice(0, 2));
  assert.equal(host.connects(), 3);
  assert.equal(host.failures(), 0);
});

void test('a catalog stale for the whole series fails after every wait, without cooling the seller', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1000);
  assert.equal((await host.select()).ok, false);
  assert.deepEqual(host.pauses(), [...BUYER_SELECTION.renewalWaitsMs]);
  assert.equal(host.connects(), BUYER_SELECTION.renewalWaitsMs.length + 1);
  assert.equal(host.failures(), 0);
});

void test('a pinned seller in renewal gets the same first short wait', async (t) => {
  const host = await rig(t);
  host.run.config.pinnedNodeId = host.run.config.sellers[0]!.nodeId;
  host.staleCatalogs(1);
  assert.equal((await host.select()).ok, true);
  assert.deepEqual(host.pauses(), [BUYER_SELECTION.renewalWaitsMs[0]]);
});

void test('cancelling during a renewal wait starts no further attempt', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1000);
  const cancel = new AbortController();
  host.cancelOnPause(() => cancel.abort());
  await assert.rejects(host.select(cancel.signal), { name: 'AbortError' });
  assert.equal(host.connects(), 1);
  assert.equal(host.pauses().length, 1);
});

void test('the renewal waits add up to the readiness tick that one fixed wait used to take', () => {
  assert.equal(
    BUYER_SELECTION.renewalWaitsMs.reduce((total, ms) => total + ms, 0),
    SELLER_READINESS.tickMs,
  );
});
