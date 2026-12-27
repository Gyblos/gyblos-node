import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { mergeDiscoveryRow } from '@gyblos/buyer/discovery-state';
import { prepareConfiguredBuyerSelection } from '@gyblos/buyer/selection-runtime';
import {
  CONTROL_LIMITS,
  PUBLIC_RECORD_KINDS,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';

import { discoveryCapacityFixture } from './support/discovery-capacity';

const identities = (rows: { owner: string; nodeId: string }[]) =>
  rows.map(({ owner, nodeId }) => ({ owner, nodeId }));

void test('open discovery admits every live verified seller, well beyond 64', async (t) => {
  const f = await discoveryCapacityFixture(t, 200);
  const state = await f.open();
  assert.equal(state.eligible(identities(f.rows), f.now()).length, 200);
  assert.equal(await state.observe(f.run.known), true);
  const known = { owner: f.run.catalog.owner, nodeId: f.run.catalog.nodeId };
  assert.equal(state.eligible([known], f.now()).length, 1);
  assert.equal((await f.saved()).rows.length, 201);
});

void test('expiry ends eligibility without deleting replay history', async (t) => {
  const f = await discoveryCapacityFixture(t);
  f.rows[0]!.presenceExpiresAt = f.now() + 1;
  await f.write(f.rows);
  const state = await f.open();
  assert.equal(state.eligible(identities(f.rows), f.now()).length, 4);
  f.setNow(f.now() + 1);
  assert.equal(state.eligible(identities(f.rows), f.now()).length, 3);
  assert.equal((await f.saved()).rows.length, 4);
});

void test('a withdrawal ends eligibility and its tombstone survives a restart', async (t) => {
  const f = await discoveryCapacityFixture(t);
  const state = await f.open();
  const old = f.seller(1);
  assert.equal(
    await state.observe({
      ...old,
      withdrawal: {
        schemaVersion: old.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: old.catalog.owner,
        nodeId: old.catalog.nodeId,
        sequence: old.presence!.sequence + 1,
        issuedAt: f.now(),
        expiresAt: old.presence!.expiresAt,
        catalogDigest: f.rows[0]!.catalogDigest,
      },
    }),
    false,
  );
  const restarted = await f.open();
  assert.equal(await restarted.observe(old), false);
  const withdrawn = { owner: old.catalog.owner, nodeId: old.catalog.nodeId };
  assert.equal(restarted.eligible([withdrawn], f.now()).length, 0);
  assert.equal((await f.saved()).rows.length, 4);
});

void test('a conflict ends eligibility without forgetting the conflicting sequence', async (t) => {
  const f = await discoveryCapacityFixture(t);
  const state = await f.open();
  const old = f.seller(1);
  assert.equal(
    await state.observe({
      ...old,
      presence: { ...old.presence!, issuedAt: old.presence!.issuedAt + 1 },
    }),
    false,
  );
  const reopened = await f.open();
  assert.equal(await reopened.observe(old), false);
  const conflicted = { owner: old.catalog.owner, nodeId: old.catalog.nodeId };
  assert.equal(reopened.eligible([conflicted], f.now()).length, 0);
});

void test('admits ignores a newer catalog digest but still refuses another owner, expiry, withdrawal and conflict', async (t) => {
  const f = await discoveryCapacityFixture(t);
  const row = f.rows[0]!;
  row.presenceExpiresAt = f.now() + 1;
  await f.write(f.rows);
  const state = await f.open();
  const { owner, nodeId, catalogDigest } = row;
  assert.equal(
    await state.permits(owner, nodeId, catalogDigest, f.now()),
    true,
  );
  assert.equal(
    await state.permits(owner, nodeId, 'a'.repeat(64), f.now()),
    false,
  );
  assert.equal(await state.admits(owner, nodeId, f.now()), true);
  assert.equal(await state.admits('another-owner', nodeId, f.now()), false);
  f.setNow(f.now() + 1);
  assert.equal(await state.admits(owner, nodeId, f.now()), false);
  const old = f.seller(2);
  const forked = f.seller(3);
  for (const live of [old, forked])
    assert.equal(
      await state.admits(live.catalog.owner, live.catalog.nodeId, f.now()),
      true,
    );
  await state.observe({
    ...old,
    withdrawal: {
      schemaVersion: old.catalog.schemaVersion,
      kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
      owner: old.catalog.owner,
      nodeId: old.catalog.nodeId,
      sequence: old.presence!.sequence + 1,
      issuedAt: f.now(),
      expiresAt: old.presence!.expiresAt,
      catalogDigest: f.rows[1]!.catalogDigest,
    },
  });
  assert.equal(
    await state.admits(old.catalog.owner, old.catalog.nodeId, f.now()),
    false,
  );
  await state.observe({
    ...forked,
    presence: { ...forked.presence!, issuedAt: forked.presence!.issuedAt + 1 },
  });
  assert.equal(
    await state.admits(forked.catalog.owner, forked.catalog.nodeId, f.now()),
    false,
  );
});

void test('a full history refuses new open sellers but keeps room for configured ones', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows - 1);
  await f.write(f.rows.map((row) => ({ ...row, presenceExpiresAt: 0 })));
  f.policy.configuredNodeIds.push(f.run.catalog.nodeId);
  const state = await f.open();
  assert.equal(await state.observe(f.seller(2000)), false);
  assert.equal(await state.observe(f.run.known), true);
  assert.equal(await state.observe(f.seller(2001)), false);
  assert.equal(await state.observe(f.seller(1)), true);
  assert.equal((await f.saved()).rows.length, BUYER_DISCOVERY.maxStateRows);
});

void test('two handles cannot overfill the last history row', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows - 1);
  const a = await f.open();
  const b = await f.open();
  const results = await Promise.allSettled([
    a.observe(f.run.known),
    b.observe(f.seller(2000)),
  ]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled' && result.value)
      .length,
    1,
  );
  const restarted = await f.open();
  assert.equal(await restarted.observe(f.seller(2001)), false);
  assert.equal((await f.saved()).rows.length, BUYER_DISCOVERY.maxStateRows);
});

void test('buyer startup composes open admission: a full history refuses softly', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows);
  const config = {
    ...f.run.config,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.invalid' },
    discovery: { ...f.run.config.discovery, open: true as const },
  };
  const prepared = await prepareConfiguredBuyerSelection(
    f.home.environment,
    config,
  );
  assert.ok(prepared.discovery);
  const wall = Date.now();
  assert.equal(
    await prepared.discovery.observe({
      ...f.run.known,
      catalog: { ...f.run.catalog, expiresAt: wall + 60000 },
      presence: { ...f.run.known.presence!, expiresAt: wall + 30000 },
    }),
    false,
  );
});

void test('a full history evicts open rows dead for over an hour, oldest first, to admit a new seller', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows);
  const dead = f.now() - BUYER_DISCOVERY.evictAfterMs - 1;
  await f.write(
    f.rows.map((row, n) => ({
      ...row,
      catalogExpiresAt: dead - n,
      presenceExpiresAt: dead - n,
    })),
  );
  const a = await f.open();
  const b = await f.open();
  assert.equal(await a.observe(f.run.known), true);
  const saved = (await f.saved()).rows as {
    nodeId: string;
    catalogDigest: string;
  }[];
  assert.equal(saved.length, BUYER_DISCOVERY.maxStateRows);
  const oldest = f.rows.at(-1)!.nodeId;
  assert.equal(
    saved.some((row) => row.nodeId === oldest),
    false,
  );
  const known = { owner: f.run.catalog.owner, nodeId: f.run.catalog.nodeId };
  assert.equal(
    await b.permits(
      known.owner,
      known.nodeId,
      saved.find((row) => row.nodeId === known.nodeId)!.catalogDigest,
      f.now(),
    ),
    true,
  );
});

void test('a full history keeps rows that expired within the hour and configured rows', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows);
  const recent = f.now() - 1;
  const old = f.now() - BUYER_DISCOVERY.evictAfterMs - 1;
  await f.write(
    f.rows.map((row, n) => ({
      ...row,
      catalogExpiresAt: n === 0 ? old : recent,
      presenceExpiresAt: n === 0 ? old : recent,
    })),
  );
  f.policy.configuredNodeIds.push(f.rows[0]!.nodeId);
  const state = await f.open();
  assert.equal(await state.observe(f.run.known), false);
  assert.equal((await f.saved()).rows.length, BUYER_DISCOVERY.maxStateRows);
});

void test('a seller evicted and seen again does not stop another buyer process', async (t) => {
  const f = await discoveryCapacityFixture(t, BUYER_DISCOVERY.maxStateRows);
  const dead = f.now() - BUYER_DISCOVERY.evictAfterMs - 1;
  await f.write(
    f.rows.map((row) => ({
      ...row,
      catalogExpiresAt: dead,
      presenceExpiresAt: dead,
      conflictedThrough: row.highWater,
    })),
  );
  const a = await f.open();
  const b = await f.open();
  assert.equal(await a.observe(f.run.known), true);
  assert.equal(await a.observe(f.seller(1)), true);
  assert.equal(await b.observe(f.seller(2)), true);
});

void test('the eviction grace outlasts every signed record lifetime', () => {
  assert.ok(
    BUYER_DISCOVERY.evictAfterMs >=
      PUBLIC_RECORD_LIMITS.catalogLifetimeMs +
        PUBLIC_RECORD_LIMITS.withdrawalLifetimeMs +
        CONTROL_LIMITS.clockSkewMs,
  );
});

void test('a fork keeps its row from being pruned until the forked records expire', async (t) => {
  const f = await discoveryCapacityFixture(t, 1);
  const held = f.rows[0]!;
  const later = 10 * BUYER_DISCOVERY.evictAfterMs;
  const merged = mergeDiscoveryRow(held, {
    ...held,
    presenceDigest: 'f'.repeat(64),
    catalogExpiresAt: held.catalogExpiresAt + later,
    presenceExpiresAt: held.presenceExpiresAt + later,
  });
  assert.equal(merged.accepted, false);
  assert.ok(merged.row.conflictedThrough > 0);
  assert.equal(merged.row.presenceExpiresAt, held.presenceExpiresAt + later);
  assert.equal(merged.row.catalogExpiresAt, held.catalogExpiresAt + later);
});
