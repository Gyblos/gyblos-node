import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import {
  BATCH_RENEWAL_STATE,
  inspectBatchPool,
  openBatchBuyerPool,
  poolSellerDeposit,
  rowlessDepositRefused,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  closedSlots,
  journalHash,
  readCatalog,
  slotId,
  writeCatalog,
  writeJournal,
} from './support/pool-slots';

async function poolAllowsSellerDeposit(
  ...args: Parameters<typeof poolSellerDeposit>
) {
  return (await poolSellerDeposit(...args)).allowed;
}

const TOTAL = '200000';
const fresh = (index: number) => index.toString(16).padStart(64, 'c');

async function markRow(
  paths: Parameters<typeof readCatalog>[0],
  nodeId: string,
  change: { uncertain?: boolean; legacy?: boolean },
) {
  const catalog = await readCatalog(paths);
  Object.assign(
    catalog.entries.find((row) => row.terms.sellerNodeId === nodeId)!,
    change,
  );
  await writeCatalog(paths, catalog);
}

void test('a closed row whose refund is credited frees its slot for a seventeenth seller in one catalog write', async (t) => {
  const { f, closed, fill } = await closedSlots(t, TOTAL);
  assert.equal(closed?.stored?.snapshot.state, 'closed');
  assert.equal(closed?.refundedAtomic, '9960');
  const ids = [f.a.terms.sellerNodeId, ...(await fill(15))];
  const hashes = await Promise.all(ids.map((id) => journalHash(f.paths, id)));
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '0',
    availableAtomic: TOTAL,
  });
  const entry = await pool.allocate(f.b.terms);
  assert.equal(entry.terms.sellerNodeId, f.b.terms.sellerNodeId);
  const rows = (await readCatalog(f.paths)).entries;
  assert.equal(rows.length, 16);
  assert.equal(
    rows.some((row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId),
    false,
  );
  assert.deepEqual(
    await Promise.all(ids.map((id) => journalHash(f.paths, id))),
    hashes,
  );
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '10000',
    availableAtomic: '190000',
  });
});

void test('a row whose seller charged part of a cut question frees its slot only when no other row can', async (t) => {
  const { f, fill, journal } = await closedSlots(t, TOTAL);
  const a = f.a.terms.sellerNodeId;
  const ids = await fill(15);
  const archive = { spentAtomic: '0', questions: ['ab'.repeat(32)] };
  const charged = async (id: string) => {
    const record = JSON.parse(journal.replaceAll(a, id));
    await writeJournal(f.paths, id, JSON.stringify({ ...record, archive }));
  };
  const listed = async () =>
    (await readCatalog(f.paths)).entries.map((row) => row.terms.sellerNodeId);
  await charged(a);
  let pool = await f.options.pool();
  await pool.allocate(f.b.terms);
  assert.equal((await listed()).includes(a), true);
  assert.equal((await listed()).includes(ids[0]!), false);
  await pool.dispose();
  for (const id of ids.slice(1)) await charged(id);
  await markRow(f.paths, f.b.terms.sellerNodeId, { uncertain: true });
  pool = await f.options.pool();
  t.after(() => pool.dispose());
  await pool.allocate({ ...f.b.terms, sellerNodeId: fresh(1) });
  assert.equal((await listed()).length, 16);
  assert.equal((await listed()).includes(a), false);
});

void test('uncertain and legacy rows never free their slot', async (t) => {
  const { f, fill, journal } = await closedSlots(t, TOTAL);
  await fill(15, { uncertain: true });
  const a = f.a.terms.sellerNodeId;
  await markRow(f.paths, a, { uncertain: true });
  let pool = await f.options.pool();
  await assert.rejects(pool.allocate(f.b.terms), {
    code: SESSION_CODES.LIMIT,
  });
  await pool.dispose();
  await markRow(f.paths, a, { uncertain: false, legacy: true });
  await writeJournal(f.paths, null, journal);
  pool = await f.options.pool();
  t.after(() => pool.dispose());
  await assert.rejects(pool.allocate(f.b.terms), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal((await pool.list()).length, 16);
});

void test('a row reserved in this process keeps its slot and frees it only after a restart proves it never funded', async (t) => {
  const { f, fill } = await closedSlots(t, TOTAL);
  await fill(15, { uncertain: true });
  let pool = await f.options.pool();
  await pool.allocate(f.b.terms);
  const c = { ...f.b.terms, sellerNodeId: fresh(1) };
  await assert.rejects(pool.allocate(c), { code: SESSION_CODES.LIMIT });
  await pool.dispose();
  pool = await f.options.pool();
  t.after(() => pool.dispose());
  await pool.allocate(c);
  const ids = (await pool.list()).map((row) => row.terms.sellerNodeId);
  assert.equal(ids.length, 16);
  assert.equal(ids.includes(f.b.terms.sellerNodeId), false);
  assert.equal(ids.includes(c.sellerNodeId), true);
});

void test('a row holding a retired channel without its settlement never frees its slot', async (t) => {
  const { f, fill } = await closedSlots(t, TOTAL, undefined, true);
  let pool = await f.options.pool();
  const b = (await pool.list()).find(
    (row) => row.terms.sellerNodeId === f.b.terms.sellerNodeId,
  )!;
  await pool.renew(
    b.terms.sellerNodeId,
    b.stored!.snapshot.channelId,
    { ...b.terms, expiresAt: b.terms.expiresAt + 1 },
    true,
  );
  await pool.dispose();
  pool = await f.options.pool();
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '10000',
    availableAtomic: '190000',
  });
  await pool.dispose();
  await fill(14, { uncertain: true });
  await markRow(f.paths, f.a.terms.sellerNodeId, { uncertain: true });
  pool = await f.options.pool();
  t.after(() => pool.dispose());
  await assert.rejects(
    pool.allocate({ ...f.b.terms, sellerNodeId: fresh(1) }),
    { code: SESSION_CODES.LIMIT },
  );
});

async function freedA(t: { after(run: () => Promise<void>): void }) {
  const slots = await closedSlots(t, TOTAL);
  const { f, fill } = slots;
  await fill(15);
  const id = f.a.terms.sellerNodeId;
  const old = await readFile(batchPoolChannelPaths(f.paths, id).state, 'utf8');
  const pool = await f.options.pool();
  await pool.allocate(f.b.terms);
  await pool.dispose();
  assert.equal(
    (await readCatalog(f.paths)).entries.some(
      (row) => row.terms.sellerNodeId === id,
    ),
    false,
  );
  const returning = { ...f.a.terms, expiresAt: f.a.terms.expiresAt + 1000 };
  return { ...slots, id, old, returning };
}

void test('a seller whose slot was freed returns with a new channel and its closed channel kept in history', async (t) => {
  const { f, id, old, returning } = await freedA(t);
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  const entry = await pool.allocate(returning);
  assert.deepEqual(entry.terms, returning);
  assert.equal(entry.stored?.snapshot.channelId, '');
  const record = JSON.parse(
    await readFile(batchPoolChannelPaths(f.paths, id).state, 'utf8'),
  );
  assert.equal(record.history.length, 1);
  const { version: _old, ...closed } = JSON.parse(old);
  const { version: _kept, ...kept } = record.history[0];
  assert.deepEqual(kept, closed);
  const row = (await readCatalog(f.paths)).entries.find(
    (each) => each.terms.sellerNodeId === id,
  )!;
  assert.equal(row.priorSpentAtomic, '40');
  assert.equal(entry.stored?.priorSpentAtomic, row.priorSpentAtomic);
  const ids = (await readCatalog(f.paths)).entries.map(
    (each) => each.terms.sellerNodeId,
  );
  assert.equal(ids.length, 16);
  assert.equal(ids.includes(slotId(0)), false);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '10000',
    availableAtomic: '190000',
  });
});

void test('a returning seller whose renewal crashes keeps its closed row', async (t) => {
  const { f, id, old, returning } = await freedA(t);
  const pool = await openBatchBuyerPool({
    paths: f.paths,
    totalDepositAtomic: TOTAL,
    now: f.a.now,
    backend: async () => ({
      inspect: async () => undefined,
      create: async () => assert.fail('no channel construction'),
      observe: async () => assert.fail('no observation'),
      renew: async () => {
        throw new Error('synthetic crash before rotation');
      },
    }),
  });
  t.after(() => pool.dispose());
  await assert.rejects(pool.allocate(returning));
  const row = (await pool.list()).find(
    (each) => each.terms.sellerNodeId === id,
  )!;
  assert.deepEqual(row.terms, f.a.terms);
  assert.equal(row.refundedAtomic, '9960');
  assert.equal(row.stored?.snapshot.state, 'closed');
  assert.equal(
    await readFile(batchPoolChannelPaths(f.paths, id).state, 'utf8'),
    old,
  );
});

void test('a returning seller whose history is full folds it and keeps the exact total', async (t) => {
  const { f, id, old, returning } = await freedA(t);
  const closed = JSON.parse(old);
  const history = [];
  for (let index = 0; index < BATCH_RENEWAL_STATE.maxHistory; index++) {
    const channelId = (await generateKeyPairSigner()).address;
    const generation = JSON.parse(old.replaceAll(closed.channelId, channelId));
    generation.terms.expiresAt = closed.terms.expiresAt - 100 + index;
    history.push(generation);
  }
  await writeJournal(
    f.paths,
    id,
    JSON.stringify({ ...closed, version: 3, history }),
  );
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  const row = await pool.allocate(returning);
  assert.equal(
    row.priorSpentAtomic,
    String(
      BigInt(closed.settlement.chargedAtomic) *
        BigInt(BATCH_RENEWAL_STATE.maxHistory + 1),
    ),
  );
  const record = JSON.parse(
    await readFile(batchPoolChannelPaths(f.paths, id).state, 'utf8'),
  );
  assert.equal(record.history.length, BATCH_RENEWAL_STATE.keepClosed);
});

void test('a closed journal past the byte reserve refuses the row-less deposit and the returning allocation before any catalog change', async (t) => {
  const { f, id, old, returning } = await freedA(t);
  const record = JSON.parse(old);
  record.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes -
      Math.floor(BATCH_RENEWAL_STATE.generationBytes / 2) -
      Buffer.byteLength(old),
  );
  await writeJournal(f.paths, id, JSON.stringify(record));
  assert.equal(await rowlessDepositRefused(f.paths, id), true);
  assert.equal(
    await poolAllowsSellerDeposit(f.paths, id, TOTAL, returning.depositAtomic),
    false,
  );
  const catalog = await readFile(f.paths.state, 'utf8');
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  await assert.rejects(pool.allocate(returning), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(await readFile(f.paths.state, 'utf8'), catalog);
});

void test('a returning seller whose journal holds a retired channel is refused before any catalog change', async (t) => {
  const { f, id, old, returning } = await freedA(t);
  const closed = JSON.parse(old);
  await writeJournal(
    f.paths,
    id,
    JSON.stringify({
      ...closed,
      version: 3,
      history: [
        {
          ...JSON.parse(
            old.replaceAll(
              closed.channelId,
              (await generateKeyPairSigner()).address,
            ),
          ),
          terms: { ...closed.terms, expiresAt: closed.terms.expiresAt - 1 },
          settlement: null,
          closing: null,
          state: 'open',
          retired: true,
        },
      ],
    }),
  );
  const catalog = await readFile(f.paths.state, 'utf8');
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  await assert.rejects(pool.allocate(returning), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(await readFile(f.paths.state, 'utf8'), catalog);
});

async function freedPreparation(t: { after(run: () => Promise<void>): void }) {
  const slots = await closedSlots(t, TOTAL);
  const { f, fill } = slots;
  await fill(14, { uncertain: true });
  await markRow(f.paths, f.a.terms.sellerNodeId, { uncertain: true });
  const c = { ...f.b.terms, sellerNodeId: fresh(1) };
  const later = { ...c, expiresAt: c.expiresAt + 1000 };
  let pool = await f.options.pool();
  await pool.allocate(c);
  await pool.dispose();
  pool = await f.options.pool();
  await pool.allocate(f.b.terms);
  assert.equal(
    (await pool.list()).some(
      (row) => row.terms.sellerNodeId === c.sellerNodeId,
    ),
    false,
  );
  const catalog = await readFile(f.paths.state, 'utf8');
  await assert.rejects(pool.allocate(later), { code: SESSION_CODES.LIMIT });
  assert.equal(await readFile(f.paths.state, 'utf8'), catalog);
  await pool.dispose();
  await markRow(f.paths, slotId(0), { uncertain: false });
  return { f, c, later };
}

void test('a freed empty preparation is adopted again with its stored terms', async (t) => {
  const { f, later } = await freedPreparation(t);
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  const entry = await pool.allocate(later);
  assert.deepEqual(entry.terms, later);
  assert.equal(entry.stored?.snapshot.channelId, '');
  assert.equal(entry.stored?.priorSpentAtomic, undefined);
  assert.equal((await inspectBatchPool(f.paths)).length, 16);
});

void test('an empty preparation whose renewal crashes is restored with its stored terms', async (t) => {
  const { f, c, later } = await freedPreparation(t);
  const options = {
    paths: f.paths,
    totalDepositAtomic: TOTAL,
    now: f.a.now,
    backend: async () => ({
      inspect: async () => undefined,
      create: async () => assert.fail('no channel construction'),
      observe: async () => assert.fail('no observation'),
      renew: async () => {
        throw new Error('synthetic crash before rewrite');
      },
    }),
  };
  const pool = await openBatchBuyerPool(options);
  await assert.rejects(pool.allocate(later));
  const row = (await pool.list()).find(
    (each) => each.terms.sellerNodeId === c.sellerNodeId,
  )!;
  assert.deepEqual(row.terms, c);
  await pool.dispose();
  const reopened = await openBatchBuyerPool(options);
  t.after(() => reopened.dispose());
  assert.equal((await reopened.list()).length, 16);
});
