import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import {
  inspectBatchPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  channelPaths,
  eligibility,
  heldPool,
  reconciler,
  REQUEST_ID,
  unsentRig,
  withRpc,
} from './support/unsent-opening';

const NOW = 1_800_000_000_000;
const SENT = 'gyblos:opening:sent';

async function earlierJournal(t: TestContext, expired: boolean) {
  const opening = await unsentRig(t, expired);
  await opening.held.dispose();
  const { state } = channelPaths(opening.rig);
  const read = async () => JSON.parse(await readFile(state, 'utf8'));
  const journal = await read();
  delete journal.pending[SENT];
  await writeFile(state, JSON.stringify(journal));
  const row = async () => {
    const [found] = await inspectBatchPool(opening.pool);
    assert.ok(found);
    return found;
  };
  const free = async (pool: BatchBuyerPool) => {
    t.after(pool.dispose);
    const { sellerNodeId } = opening.rig.terms;
    assert.equal(
      await pool.resolve(
        sellerNodeId,
        undefined,
        journal.channelId,
        REQUEST_ID,
      ),
      true,
    );
    return pool;
  };
  return { opening, journal, read, row, free };
}

void test('an opening an earlier version stored without its sent mark is not listed as an open channel once its request is freed', async (t) => {
  const { opening, journal, read, row, free } = await earlierJournal(t, true);
  const pool = await free(await heldPool(opening.rig, NOW));
  const freed = await row();
  assert.equal(freed.requestId, null);
  assert.equal(freed.uncertain, false);
  assert.equal(freed.stored?.openingPending, true);
  assert.equal(buyerChannelRows([freed], NOW)[0]?.depositPending, true);
  assert.deepEqual(await read(), {
    ...journal,
    pending: { [SENT]: journal.channelId },
  });
  const reconcile = reconciler(
    opening.local.rpc,
    (seller, channelId, requestId) =>
      pool.resolve(seller, undefined, channelId, requestId),
    opening.records,
  );
  await reconcile(opening.pool, [freed], {}, t.signal);
  assert.equal((await row()).stored?.notCreated, true);
  assert.deepEqual(buyerChannelRows([await row()], NOW), []);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '0',
    availableAtomic: '1000',
  });
});

void test('a channel whose deposit was confirmed and never used stays open when the pool opens again', async (t) => {
  const { opening, journal, read, row } = await earlierJournal(t, false);
  const confirmed = JSON.parse(await readFile(opening.pool.state, 'utf8'));
  Object.assign(confirmed.entries[0], { requestId: null, uncertain: false });
  await writeFile(opening.pool.state, JSON.stringify(confirmed));
  const pool = await heldPool(opening.rig, NOW);
  t.after(pool.dispose);
  assert.deepEqual(await read(), journal);
  const listed = await row();
  assert.equal(listed.stored?.openingPending, undefined);
  assert.equal(buyerChannelRows([listed], NOW)[0]?.depositPending, false);
});

void test('an opening an earlier version stored without its sent mark is recorded open when the chain shows its deposit', async (t) => {
  const { opening, journal, read, row, free } = await earlierJournal(t, false);
  await opening.rig.seller().open(JSON.stringify(journal.opening));
  await free(await heldPool(opening.rig, NOW));
  const reconcile = reconciler(
    opening.local.rpc,
    opening.release,
    opening.records,
  );
  await reconcile(opening.pool, [await row()], {}, t.signal);
  assert.deepEqual(await read(), journal);
  const recorded = await row();
  assert.equal(recorded.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(recorded.stored.openingPending, undefined);
});

void test('opening the pool leaves the journal of a question that was recorded as it is', async (t) => {
  const { opening, journal, read } = await earlierJournal(t, false);
  journal.requests[REQUEST_ID] = {
    requestId: REQUEST_ID,
    requestDigest: '22'.repeat(32),
    maxAtomic: '4',
    bill: null,
    accepted: false,
  };
  await writeFile(channelPaths(opening.rig).state, JSON.stringify(journal));
  const pool = await heldPool(opening.rig, NOW);
  t.after(pool.dispose);
  assert.deepEqual(await read(), journal);
});

for (const { left, pending } of [
  {
    left: 'refused by its seller',
    pending: (channelId: string) => ({ [SENT]: `refused:${channelId}` }),
  },
  {
    left: 'whose withdrawal had begun',
    pending: () => ({ 'gyblos:withdrawal:intent': 'synthetic' }),
  },
])
  void test(`opening the pool leaves the journal of an opening ${left} as it is`, async (t) => {
    const { opening, journal, read, row } = await earlierJournal(t, false);
    Object.assign(journal.pending, pending(journal.channelId));
    await writeFile(channelPaths(opening.rig).state, JSON.stringify(journal));
    const pool = await heldPool(opening.rig, NOW);
    t.after(pool.dispose);
    assert.equal((await row()).requestId, REQUEST_ID);
    assert.deepEqual(await read(), journal);
  });

for (const { chain, blocker, released, created } of [
  { chain: 'proves its opening ended', blocker: null, released: 1 },
  {
    chain: 'can still accept its opening',
    blocker: SESSION_CODES.STATUS_UNKNOWN,
    released: 0,
  },
  {
    chain: 'cannot be read',
    blocker: SESSION_CODES.STATUS_UNKNOWN,
    released: 0,
  },
  { chain: 'shows its deposit', blocker: null, released: 0, created: true },
])
  void test(`a channel an earlier version left open, unused and without its request is checked when the chain ${chain}`, async (t) => {
    const { opening, journal, read, row } = await earlierJournal(
      t,
      released === 1 || chain === 'cannot be read',
    );
    if (created)
      await opening.rig.seller().open(JSON.stringify(journal.opening));
    const catalog = JSON.parse(await readFile(opening.pool.state, 'utf8'));
    Object.assign(catalog.entries[0], { requestId: null, uncertain: false });
    await writeFile(opening.pool.state, JSON.stringify(catalog));
    const pool = await heldPool(opening.rig, NOW);
    t.after(pool.dispose);
    const freed: string[] = [];
    const { rpc } = opening.local;
    const result = await eligibility(
      opening.rig,
      NOW,
      chain === 'cannot be read'
        ? withRpc(rpc, {
            getAccountInfo: () => ({
              send: async () => assert.fail('synthetic read failure'),
            }),
          })
        : rpc,
      opening.records,
      async (seller, channelId, requestId) => {
        freed.push(channelId);
        return pool.resolve(seller, undefined, channelId, requestId);
      },
    );
    assert.equal(result.blocker, blocker);
    assert.deepEqual(freed, released ? [journal.channelId] : []);
    assert.equal((await row()).stored?.notCreated, released ? true : undefined);
    if (!released) assert.deepEqual(await read(), journal);
  });
