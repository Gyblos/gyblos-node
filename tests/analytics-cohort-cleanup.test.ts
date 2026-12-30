import assert from 'node:assert/strict';
import test from 'node:test';

import { expire, forget, refresh } from '@gyblos/analytics/app';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const day = 86_400_000;
const start = 21_000 * day;

void test('a withdrawal between cleanup pages cannot replace final D90 counts with the remaining rows', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const bindings = {
    ANALYTICS_DB: db,
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  const total = 2011;
  const add = db.raw.prepare(
    'INSERT INTO analytics_accounts(owner,signup,signup_day,covered) VALUES(?,?,?,1)',
  );
  const call = db.raw.prepare(
    'INSERT INTO analytics_activity(owner,day,first,last) VALUES(?,?,?,?)',
  );
  for (let i = 0; i < total; i++) {
    const owner = crypto.randomUUID();
    add.run(owner, start, start);
    call.run(owner, start, start + 1, start + 1);
  }
  db.raw
    .prepare('INSERT INTO analytics_pending(signup_day,due) VALUES(?,?)')
    .run(start, start + day);
  const count = () =>
    db.raw.prepare('SELECT count(*) n FROM analytics_accounts').get()?.n;
  const history = () =>
    db.raw
      .prepare(
        'SELECT signups,activated FROM analytics_cohorts WHERE signup_day=?',
      )
      .get(start);
  await refresh(bindings, start + 90 * day);
  assert.equal(history()?.signups, total);
  assert.equal(history()?.activated, total);
  const during = start + 91 * day;
  const run = db.batch.bind(db);
  let interleaved = false;
  db.batch = async (statements) => {
    const result = await run(statements);
    if (!interleaved && count() === 11) {
      interleaved = true;
      const owner = db.raw
        .prepare('SELECT owner FROM analytics_accounts LIMIT 1')
        .get()?.owner;
      assert.ok(await forget(bindings, owner, during));
      assert.equal(count(), 10);
      await refresh(bindings, during);
    }
    return result;
  };
  await expire(bindings, during);
  assert.ok(interleaved);
  assert.equal(count(), 0);
  assert.equal(history()?.signups, total);
  assert.equal(history()?.activated, total);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_pending').get()?.n,
    0,
  );
});
