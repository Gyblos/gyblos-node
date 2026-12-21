import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { SELLER_READINESS } from '@gyblos/config';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext, options: { realPause?: boolean } = {}) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  let staleCatalogs = 0;
  let connects = 0;
  let identityChecks = 0;
  const pauses: number[] = [];
  let cancelOnPause: (() => void) | undefined;
  let resolveAfterCancel = false;
  const fakePause = async (ms: number, signal?: AbortSignal) => {
    pauses.push(ms);
    cancelOnPause?.();
    if (signal?.aborted && !resolveAfterCancel) throw signal.reason;
  };
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    ...(options.realPause ? {} : { pause: fakePause }),
    verifyIdentity: async () => {
      identityChecks++;
      return true;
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
    identityChecks: () => identityChecks,
    pauses: () => pauses,
    resolvePausesAfterCancel: () => {
      resolveAfterCancel = true;
    },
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

void test('a pause that resolves after the caller cancelled starts no further attempt', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1000);
  const cancel = new AbortController();
  let checksAtCancel = -1;
  host.cancelOnPause(() => {
    checksAtCancel = host.identityChecks();
    cancel.abort();
  });
  host.resolvePausesAfterCancel();
  assert.equal((await host.select(cancel.signal)).ok, false);
  assert.equal(host.connects(), 1);
  assert.equal(host.identityChecks(), checksAtCancel);
});

void test('the default renewal wait takes the first short step', async (t) => {
  const host = await rig(t, { realPause: true });
  host.staleCatalogs(1);
  const started = Date.now();
  assert.equal((await host.select()).ok, true);
  assert.ok(Date.now() - started >= BUYER_SELECTION.renewalWaitsMs[0]! - 10);
  assert.equal(host.connects(), 2);
});

void test('cancelling the default renewal wait rejects without another attempt', async (t) => {
  const host = await rig(t, { realPause: true });
  host.staleCatalogs(1000);
  const cancel = new AbortController();
  const timer = setTimeout(() => cancel.abort(), 50);
  try {
    await assert.rejects(host.select(cancel.signal), { name: 'AbortError' });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(host.connects(), 1);
});

void test('every attempt verifies the seller identity again', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(2);
  assert.equal((await host.select()).ok, true);
  assert.equal(host.connects(), 3);
  assert.ok(host.identityChecks() >= host.connects());
});

void test('the renewal waits add up to the readiness tick that one fixed wait used to take', () => {
  assert.equal(
    BUYER_SELECTION.renewalWaitsMs.reduce((total, ms) => total + ms, 0),
    SELLER_READINESS.tickMs,
  );
});
