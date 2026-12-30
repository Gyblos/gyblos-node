import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';

import {
  channelPaths,
  eligibility,
  reconciler,
  REQUEST_ID,
  unsentRig,
  withRpc,
  type Records,
} from './support/unsent-opening';

const NOW = 1_800_000_000_000;
type Opening = Awaited<ReturnType<typeof unsentRig>>;

async function journalOf(opening: Opening) {
  return JSON.parse(await readFile(channelPaths(opening.rig).state, 'utf8'));
}

async function rowOf(opening: Opening) {
  const entries = await inspectBatchPool(opening.pool, { includeLegacy: true });
  const row = entries.find(
    (entry) => entry.terms.sellerNodeId === opening.rig.terms.sellerNodeId,
  );
  assert.ok(row);
  return { entries, row };
}

async function land(opening: Opening) {
  const { opening: deposit } = await journalOf(opening);
  await opening.rig.seller().open(JSON.stringify(deposit));
}

async function stuck(t: TestContext) {
  const opening = await unsentRig(t, false);
  await land(opening);
  const { sellerNodeId } = opening.rig.terms;
  assert.equal(await opening.held.resolve(sellerNodeId, REQUEST_ID), true);
  const journal = await journalOf(opening);
  assert.equal(journal.state, SESSION_STATES.OPEN);
  assert.equal(journal.cumulativeAtomic, '0');
  assert.deepEqual(journal.requests, {});
  assert.equal(journal.closing, null);
  assert.equal(journal.settlement, null);
  assert.deepEqual(journal.pending, {
    'gyblos:opening:sent': journal.channelId,
  });
  const { entries, row } = await rowOf(opening);
  assert.equal(row.ready, true);
  assert.equal(row.uncertain, false);
  assert.equal(row.requestId, null);
  assert.equal(row.refundedAtomic, '0');
  assert.equal(buyerChannelRows([row], NOW)[0]?.depositPending, true);
  return { opening, journal, entries };
}

function failures(records: Records) {
  return records.filter(
    (record) => record.outcome === DIAGNOSTIC_OUTCOMES.FAILURE,
  );
}

async function assertUsable(
  opening: Opening,
  before: Awaited<ReturnType<typeof journalOf>>,
) {
  const after = await journalOf(opening);
  assert.deepEqual(after, { ...before, pending: {} });
  const { row } = await rowOf(opening);
  assert.equal(buyerChannelRows([row], NOW)[0]?.depositPending, false);
  assert.deepEqual(opening.released, []);
  assert.deepEqual(failures(opening.records), []);
  const { depositAtomic } = opening.rig.terms;
  assert.deepEqual(
    await eligibility(
      opening.rig,
      NOW,
      opening.local.rpc,
      opening.records,
      opening.release,
    ),
    {
      blocker: null,
      channelRemainingAtomic: depositAtomic,
      channelId: before.channelId,
    },
  );
}

void test('a channel left opening by an earlier version is recorded open once the chain proves its deposit', async (t) => {
  const { opening, journal, entries } = await stuck(t);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  assert.equal(await reconcile(opening.pool, entries, {}, t.signal), false);
  await assertUsable(opening, journal);
});

void test('a deposit whose channel has a history too long to list is recorded from its account', async (t) => {
  const { opening, journal, entries } = await stuck(t);
  opening.local.incomplete(true);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  assert.equal(await reconcile(opening.pool, entries, {}, t.signal), false);
  opening.local.incomplete(false);
  await assertUsable(opening, journal);
});

void test('a deposit the chain does not show yet stays opening', async (t) => {
  const opening = await unsentRig(t, false);
  const { sellerNodeId } = opening.rig.terms;
  assert.equal(await opening.held.resolve(sellerNodeId, REQUEST_ID), true);
  const before = await journalOf(opening);
  const { entries } = await rowOf(opening);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  assert.equal(await reconcile(opening.pool, entries, {}, t.signal), false);
  assert.deepEqual(await journalOf(opening), before);
  assert.deepEqual(opening.released, []);
});

void test('a landed deposit whose request nobody runs frees its row first, then is recorded', async (t) => {
  const opening = await unsentRig(t, false);
  await land(opening);
  const before = await journalOf(opening);
  const { entries, row } = await rowOf(opening);
  assert.equal(row.requestId, REQUEST_ID);
  assert.equal(row.uncertain, true);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  assert.equal(
    await reconcile(
      opening.pool,
      entries,
      { activeRequest: (id) => id === REQUEST_ID },
      t.signal,
    ),
    false,
  );
  assert.deepEqual((await rowOf(opening)).row, row);
  assert.equal(await reconcile(opening.pool, entries, {}, t.signal), true);
  assert.deepEqual(await journalOf(opening), before);
  const freed = await rowOf(opening);
  assert.equal(freed.row.requestId, null);
  assert.equal(freed.row.uncertain, false);
  assert.equal(
    await reconcile(opening.pool, freed.entries, {}, t.signal),
    false,
  );
  assert.deepEqual(await journalOf(opening), { ...before, pending: {} });
  assert.deepEqual(opening.records, []);
});

void test('a landed deposit never frees a row whose question reached the seller', async (t) => {
  const opening = await unsentRig(t, false);
  await land(opening);
  const paths = channelPaths(opening.rig);
  const journal = await journalOf(opening);
  journal.requests[REQUEST_ID] = {
    requestId: REQUEST_ID,
    requestDigest: '22'.repeat(32),
    maxAtomic: '4',
    bill: null,
    accepted: false,
  };
  await writeFile(paths.state, JSON.stringify(journal));
  const { entries, row } = await rowOf(opening);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  assert.equal(await reconcile(opening.pool, entries, {}, t.signal), false);
  assert.deepEqual((await rowOf(opening)).row, row);
  assert.deepEqual(await journalOf(opening), journal);
});

void test('a landed deposit is not recorded when the chain read fails, and the seller stays usable because its next question waits', async (t) => {
  const { opening, journal, entries } = await stuck(t);
  const unread = withRpc(opening.local.rpc, {
    getTransaction: () => ({
      send: async () => assert.fail('synthetic chain read failure'),
    }),
  });
  const reconcile = reconciler(unread, opening.release, opening.records);
  await reconcile(opening.pool, entries, {}, t.signal);
  assert.deepEqual(await journalOf(opening), journal);
  assert.equal(failures(opening.records).length, 0);
  const answer = await eligibility(
    opening.rig,
    NOW,
    unread,
    opening.records,
    opening.release,
  );
  assert.equal(answer.blocker, null);
  assert.equal(answer.channelId, journal.channelId);
});

void test('a landed deposit is recorded from its own transaction when the list of transactions is incomplete', async (t) => {
  const { opening, journal, entries } = await stuck(t);
  opening.local.incomplete(true);
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  await reconcile(opening.pool, entries, {}, t.signal);
  await assertUsable(opening, journal);
});
