import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { SELLER_READINESS } from '@gyblos/config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  CONTROL_CODES,
  CONTROL_METHODS,
  CONTROL_VERSION,
} from '@gyblos/protocol/constants';
import { parseControlQuery } from '@gyblos/protocol/control-requests';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext, options: { realPause?: boolean } = {}) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  let staleCatalogs = 0;
  let omittingCatalogs = 0;
  let swappedCatalogs = 0;
  let swappedPresence: typeof renewedPresence;
  const otherModels = {
    ...run.catalog,
    models: run.catalog.models.map((model) => ({
      ...model,
      modelId: `${model.modelId}-other`,
    })),
  };
  const omitting = await signPublicV2(otherModels, run.nodeSigner);
  const presence = (await run.client.getPresence()).record;
  const omittingPresence = await signPublicV2(
    { ...presence, catalogDigest: await catalogDigestV2(otherModels) },
    run.nodeSigner,
  );
  const renewed = { ...run.catalog, sequence: presence.sequence + 1 };
  const renewedPresence = await signPublicV2(
    {
      ...presence,
      sequence: renewed.sequence + 1,
      catalogDigest: await catalogDigestV2(renewed),
    },
    run.nodeSigner,
  );
  const exchange: typeof run.wire.transport.exchange = (frame, ...rest) => {
    const { method, requestId } = parseControlQuery(frame);
    if (method !== CONTROL_METHODS.PRESENCE || swappedCatalogs === 0)
      return run.wire.transport.exchange(frame, ...rest);
    swappedCatalogs--;
    return Promise.resolve({
      version: CONTROL_VERSION,
      requestId,
      result: { method, presence: swappedPresence },
    });
  };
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
        { ...run.wire.transport, exchange, remoteNodeId: run.catalog.nodeId },
        { ...run.trust(), now: run.context.now },
      );
      const catalog = client.getCatalog.bind(client);
      const current = client.getPresence.bind(client);
      let omitted = false;
      return Object.assign(client, {
        getPresence: (...args: Parameters<typeof current>) =>
          omitted ? Promise.resolve(omittingPresence) : current(...args),
        getCatalog: (...args: Parameters<typeof catalog>) => {
          if (staleCatalogs > 0) {
            staleCatalogs--;
            throw new SellerRefusal(CONTROL_CODES.STALE);
          }
          if (omittingCatalogs > 0) {
            omittingCatalogs--;
            omitted = true;
            return Promise.resolve(omitting);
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
    omittingCatalogs: (count: number) => {
      omittingCatalogs = count;
    },
    swappedCatalogs: (count: number, forged?: 'forged') => {
      swappedPresence = forged
        ? { record: presence, signature: omittingPresence.signature }
        : renewedPresence;
      swappedCatalogs = count;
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
    cooldownUntil: () =>
      dependencies.stats.get(run.config.sellers[0]!.nodeId)?.cooldownUntil ??
      null,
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

void test("a catalog renewed between this buyer's catalog and presence reads resumes after one short wait", async (t) => {
  const host = await rig(t);
  host.swappedCatalogs(1);
  assert.equal((await host.select()).ok, true);
  assert.deepEqual(host.pauses(), [BUYER_SELECTION.renewalWaitsMs[0]]);
  assert.equal(host.connects(), 2);
  assert.equal(host.failures(), 0);
  assert.equal(host.cooldownUntil(), null);
});

void test('a presence with a bad signature cools the seller and is not retried', async (t) => {
  const host = await rig(t);
  host.swappedCatalogs(1, 'forged');
  assert.equal((await host.select()).ok, false);
  assert.deepEqual(host.pauses(), []);
  assert.equal(host.failures(), 1);
});

void test('a presence that never matches the catalog ends with the series, without cooling the seller', async (t) => {
  const host = await rig(t);
  host.swappedCatalogs(1000);
  assert.equal((await host.select()).ok, false);
  assert.deepEqual(host.pauses(), [...BUYER_SELECTION.renewalWaitsMs]);
  assert.equal(host.failures(), 0);
  assert.equal(host.cooldownUntil(), null);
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

void test('a renewed catalog that still omits the requested model keeps the seller in the series', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1);
  host.omittingCatalogs(1);
  assert.equal((await host.select()).ok, true);
  assert.deepEqual(host.pauses(), BUYER_SELECTION.renewalWaitsMs.slice(0, 2));
  assert.equal(host.connects(), 3);
  assert.equal(host.failures(), 0);
});

void test('a renewed catalog that keeps omitting the requested model ends with the series', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(1);
  host.omittingCatalogs(1000);
  assert.equal((await host.select()).ok, false);
  assert.deepEqual(host.pauses(), [...BUYER_SELECTION.renewalWaitsMs]);
  assert.equal(host.connects(), BUYER_SELECTION.renewalWaitsMs.length + 1);
  assert.equal(host.failures(), 0);
});

void test('a catalog that omits the requested model without renewing is not waited for', async (t) => {
  const host = await rig(t);
  host.omittingCatalogs(1000);
  const result = await host.select();
  assert.equal(
    result.ok ? null : result.code,
    SELLER_SELECTION_CODES.NO_CANDIDATES,
  );
  assert.deepEqual(host.pauses(), []);
  assert.equal(host.failures(), 0);
});

void test('every attempt verifies the seller identity again', async (t) => {
  const host = await rig(t);
  host.staleCatalogs(2);
  assert.equal((await host.select()).ok, true);
  assert.equal(host.connects(), 3);
  assert.equal(host.identityChecks(), 4);
});

void test('the renewal waits add up to the readiness tick that one fixed wait used to take', () => {
  assert.equal(
    BUYER_SELECTION.renewalWaitsMs.reduce((total, ms) => total + ms, 0),
    SELLER_READINESS.tickMs,
  );
});
