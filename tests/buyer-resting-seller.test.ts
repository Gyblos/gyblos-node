import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';

import { discoveryRun } from './support/buyer-discovery';
import { listing, renewalRig, type Config } from './support/renewal-rig';

const REST_MS = 30_000;
const DIALS_PER_ASK = 2;

async function buyerWithOneSeller(
  t: TestContext,
  adjust?: (config: Config) => Config,
) {
  const rig = await renewalRig(t, (run) => [listing(run)], adjust);
  const { connect } = rig.endpoint;
  const seller = { off: false, dials: 0 };
  rig.endpoint.connect = async (...remote) => {
    seller.dials++;
    if (seller.off) throw new Error('synthetic seller that is off');
    return connect(...remote);
  };
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(undefined),
    ...(rig.config.pinnedNodeId && { pinnedNodeId: rig.config.pinnedNodeId }),
    priceCeilings: rig.config.request.priceCeilings,
    unresolved: async () => false,
    noCandidates: noCandidateLeft,
    reference: async () => undefined,
    now: rig.run.context.now,
  });
  t.after(() => router.close());
  const ask = async () => {
    const renewal = listingRenewal(1);
    const { result } = await router.execute(
      {
        select: (excluded, signal, route) =>
          rig.select(renewal, { excluded, signal, route }),
        relist: renewal.turn,
        free: async () => assert.fail('priced quote'),
        paid: async () => 'answered',
      },
      new AbortController().signal,
    );
    return result;
  };
  return { rig, seller, ask };
}

const restingRow = (cooldownUntil: number) => ({
  successes: 1,
  failures: 1,
  latencyMs: 1,
  waitAccuracy: null,
  cooldownUntil,
  quotedWaitMs: null,
  observedWaitMs: null,
});
const chosen = (config: Config): Config => ({
  ...config,
  pinnedNodeId: config.sellers[0]!.nodeId,
});
const noSeller = (error: unknown) =>
  error instanceof FreeSelectionFailure &&
  error.decision.code === SELLER_SELECTION_CODES.NO_CANDIDATES &&
  error.retryAt !== undefined;

void test('the only seller is asked again by the next question when it comes back before its rest ends', async (t) => {
  const { seller, ask } = await buyerWithOneSeller(t);
  seller.off = true;
  await assert.rejects(ask(), noSeller);
  seller.off = false;
  assert.equal(await ask(), 'answered');
});

void test('a chosen seller is asked again by the next question when it comes back before its rest ends', async (t) => {
  const { seller, ask } = await buyerWithOneSeller(t, chosen);
  seller.off = true;
  await assert.rejects(ask(), FreeSelectionFailure);
  seller.off = false;
  assert.equal(await ask(), 'answered');
});

void test('the only seller is asked while the connection of an earlier question is still closing', async (t) => {
  const { rig, seller } = await buyerWithOneSeller(t);
  const snapshots = createSnapshotCache();
  const { signal } = new AbortController();
  const ask = () => {
    const renewal = listingRenewal(1);
    return renewal.serve(signal, () => rig.select(renewal, { snapshots }));
  };
  let end = () => {};
  snapshots.retire(
    rig.run.catalog.nodeId,
    new Promise<void>((resolve) => {
      end = resolve;
    }),
  );
  setTimeout(() => end(), 200);
  assert.equal((await ask()).nodeId, rig.run.catalog.nodeId);
  assert.equal(seller.dials, 1);
});

void test('a resting seller that could not be reached in time keeps the time to try again', async (t) => {
  const { rig, seller } = await buyerWithOneSeller(t);
  const { nodeId } = rig.run.catalog;
  const cooldownUntil = rig.run.context.now() + REST_MS;
  rig.stats().set(nodeId, restingRow(cooldownUntil));
  const snapshots = createSnapshotCache();
  snapshots.retire(nodeId, new Promise<void>(() => {}));
  const renewal = listingRenewal(1);
  const { signal } = new AbortController();
  await assert.rejects(
    renewal.serve(signal, () => rig.select(renewal, { snapshots })),
    (error) =>
      error instanceof FreeSelectionFailure && error.retryAt === cooldownUntil,
  );
  assert.equal(seller.dials, 0);
  assert.equal(rig.stats().get(nodeId)?.cooldownUntil, cooldownUntil);
});

void test('a seller that could not be reached keeps the time to try again while the question may still wait', async (t) => {
  const { rig, seller } = await buyerWithOneSeller(t);
  seller.off = true;
  const renewal = listingRenewal(
    1,
    busyWait(parseBuyerRoutingPolicy(undefined)),
  );
  await assert.rejects(rig.select(renewal), noSeller);
  assert.equal(renewal.wait.open(), true);
});

void test('a seller that is still off is asked once by each question, and the question ends as before', async (t) => {
  const { rig, seller, ask } = await buyerWithOneSeller(t);
  seller.off = true;
  for (const asked of [1, 2, 3]) {
    await assert.rejects(ask(), noSeller);
    assert.equal(seller.dials, asked * DIALS_PER_ASK);
  }
  const [row] = [...rig.stats().values()];
  assert.ok((row?.cooldownUntil ?? 0) > rig.run.context.now());
});

void test('a chosen seller that is still off is asked once by each question', async (t) => {
  const { seller, ask } = await buyerWithOneSeller(t, chosen);
  seller.off = true;
  for (const asked of [1, 2, 3]) {
    await assert.rejects(ask(), FreeSelectionFailure);
    assert.equal(seller.dials, asked * DIALS_PER_ASK);
  }
});

for (const rests of [false, true])
  void test(`a chosen seller whose earlier connection does not finish closing is waited for once (resting: ${rests})`, async (t) => {
    const { rig, seller } = await buyerWithOneSeller(t, chosen);
    const { nodeId } = rig.run.catalog;
    const cooldownUntil = rests ? rig.run.context.now() + REST_MS : undefined;
    if (cooldownUntil) rig.stats().set(nodeId, restingRow(cooldownUntil));
    const snapshots = createSnapshotCache();
    snapshots.retire(nodeId, new Promise<void>(() => {}));
    const renewal = listingRenewal(1);
    const { signal } = new AbortController();
    const started = performance.now();
    await assert.rejects(
      renewal.serve(signal, () => rig.select(renewal, { snapshots })),
      (error) =>
        error instanceof FreeSelectionFailure &&
        (!rests || error.retryAt === cooldownUntil),
    );
    assert.ok(performance.now() - started < 15_000);
    assert.equal(seller.dials, 0);
  });

void test('questions that were already waiting when the only seller failed do not ask it again', async (t) => {
  const { seller, ask } = await buyerWithOneSeller(t);
  seller.off = true;
  const ended = await Promise.allSettled([ask(), ask(), ask()]);
  for (const { status } of ended) assert.equal(status, 'rejected');
  assert.equal(seller.dials, DIALS_PER_ASK);
});

void test('a resting seller is not asked while another one answers', async (t) => {
  const other = await discoveryRun();
  t.after(() => other.wire.close());
  const rig = await renewalRig(t, (run) => [listing(run, other)]);
  const dialed: string[] = [];
  const { connect } = rig.endpoint;
  rig.endpoint.connect = async (remote, ...rest) => {
    dialed.push(remote.id().toString());
    return connect(remote, ...rest);
  };
  rig
    .stats()
    .set(other.catalog.nodeId, restingRow(rig.run.context.now() + REST_MS));
  const renewal = listingRenewal(1);
  const { signal } = new AbortController();
  const winner = await renewal.serve(signal, () => rig.select(renewal));
  assert.equal(winner.nodeId, rig.run.catalog.nodeId);
  assert.deepEqual([...new Set(dialed)], [rig.run.catalog.nodeId]);
  assert.equal(
    rig.stats().get(other.catalog.nodeId)?.cooldownUntil,
    rig.run.context.now() + REST_MS,
  );
});
