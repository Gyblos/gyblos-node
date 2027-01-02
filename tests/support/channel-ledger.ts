import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import type { SessionRequest } from '@gyblos/protocol/payment-session';

export interface Charge {
  entry: SessionRequest;
  cost: bigint;
}

export function channelWindow(
  deposit: bigint,
  slots: number,
  file = ':memory:',
  channel = 'memory',
) {
  assert.ok(Number.isSafeInteger(slots) && slots > 0 && slots <= 500);
  assert.ok(deposit > 0n && deposit <= BigInt(Number.MAX_SAFE_INTEGER));
  const db = new DatabaseSync(file);
  db.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK(id=1),channel TEXT NOT NULL,deposit INTEGER NOT NULL,epoch INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS charges (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL, cap INTEGER NOT NULL CHECK(cap>0),
 position INTEGER, amount INTEGER CHECK(amount>=0 AND amount<=cap), batch TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK(done IN(0,1)),
 CHECK(done=0 OR amount IS NOT NULL)
 ) STRICT;`);
  const bind = db
    .prepare(
      'INSERT INTO owner VALUES(1,?,?,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1 WHERE channel=excluded.channel AND deposit=excluded.deposit RETURNING epoch',
    )
    .get(channel, deposit);
  assert.ok(bind && typeof bind.epoch === 'number');
  const epoch = bind.epoch;
  const check = db.prepare('SELECT epoch FROM owner WHERE id=1');
  const totals =
    db.prepare(`SELECT (SELECT deposit FROM owner WHERE id=1) AS balance, count(*) FILTER (WHERE done=0) AS active,
 coalesce(sum(CASE WHEN done=1 THEN amount ELSE cap END),0) AS used,
 coalesce(sum(amount) FILTER(WHERE done=1),0) AS paid,
 count(*) FILTER (WHERE batch IS NOT NULL AND done=0) AS pending FROM charges`);
  function summary() {
    const row = totals.get();
    assert.ok(
      row &&
        typeof row.used === 'number' &&
        typeof row.paid === 'number' &&
        typeof row.active === 'number',
    );
    const balance = row.balance;
    assert.ok(typeof balance === 'number');
    const available = BigInt(balance) - BigInt(row.used);
    assert.ok(available >= 0n);
    return {
      available,
      active: row.active,
      paid: BigInt(row.paid),
      pending: row.pending !== 0,
    };
  }
  function write<T>(change: () => T) {
    db.exec('BEGIN IMMEDIATE');
    try {
      assert.equal(check.get()?.epoch, epoch, 'retired writer');
      const result = change();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const admit = db.prepare(
    'INSERT INTO charges(id,digest,cap) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING',
  );
  const prepare = db.prepare(
    'UPDATE charges SET batch=?,amount=?,position=? WHERE id=? AND digest=? AND cap=? AND done=0 AND batch IS NULL',
  );
  const commit = db.prepare(
    'UPDATE charges SET done=1 WHERE batch=? AND done=0',
  );
  const release = db.prepare(
    'UPDATE charges SET amount=0,done=1 WHERE id=? AND done=0 AND batch IS NULL',
  );
  return {
    summary,
    close: () => db.close(),
    available: () => summary().available,
    size: () => summary().active,
    admit(entry: SessionRequest) {
      if (
        !/^[a-f0-9]{32}$/.test(entry.requestId) ||
        !/^[a-f0-9]{64}$/.test(entry.requestDigest) ||
        !/^([1-9][0-9]{0,15})$/.test(entry.maxAtomic)
      )
        return false;
      const cap = BigInt(entry.maxAtomic);
      return write(() => {
        const state = summary();
        if (state.active >= slots || cap > state.available) return false;
        return (
          admit.run(entry.requestId, entry.requestDigest, cap).changes === 1
        );
      });
    },
    recharge(amount: bigint) {
      write(() => {
        assert.ok(amount > 0n);
        const row = db
          .prepare(
            'UPDATE owner SET deposit=deposit+? WHERE id=1 RETURNING deposit',
          )
          .get(amount);
        assert.ok(Number.isSafeInteger(row?.deposit));
      });
    },
    end(id: string, cost: bigint) {
      write(() => {
        assert.equal(cost, 0n);
        assert.equal(release.run(id).changes, 1);
      });
    },
    prepare(batch: string, lines: Charge[]) {
      write(() => {
        assert.ok(!summary().pending);
        for (const [index, { entry, cost }] of lines.entries()) {
          assert.ok(cost > 0n);
          assert.equal(
            prepare.run(
              batch,
              cost,
              index,
              entry.requestId,
              entry.requestDigest,
              BigInt(entry.maxAtomic),
            ).changes,
            1,
          );
        }
      });
    },
    confirm(batch: string, count: number) {
      write(() => assert.equal(commit.run(batch).changes, count));
    },
    approval() {
      return db
        .prepare(
          'SELECT id,digest,cap,amount,batch FROM charges WHERE done=0 AND batch IS NOT NULL ORDER BY position',
        )
        .all()
        .map((row) => {
          assert.ok(
            typeof row.id === 'string' &&
              typeof row.digest === 'string' &&
              typeof row.cap === 'number' &&
              typeof row.amount === 'number' &&
              typeof row.batch === 'string',
          );
          return {
            entry: {
              requestId: row.id,
              requestDigest: row.digest,
              maxAtomic: String(row.cap),
            },
            cost: BigInt(row.amount),
            batch: row.batch,
          };
        });
    },
    outstanding() {
      return db
        .prepare(
          'SELECT id,digest,cap,amount,batch,position FROM charges WHERE done=0 ORDER BY id',
        )
        .all();
    },
  };
}
