import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import {
  expire,
  forget,
  readDashboard,
  receiveBrowser,
  receiveFact,
  refresh,
} from '@gyblos/analytics/app';
import { EVENT, VERSION } from '@gyblos/sdk-analytics';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const day = 86400000;
const base = 21000 * day;
const id = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const origin = 'https://console.example';
function fixture(t: TestContext) {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const bindings = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    ANALYTICS_ORIGIN: origin,
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  let sequence = 100;
  function emit(
    owner: number,
    name: string,
    time: number,
    operation = sequence++,
    received = time,
  ) {
    return receiveFact(
      bindings,
      JSON.stringify({
        version: VERSION,
        owner: id(owner),
        operation: id(operation),
        time: base + time,
        name,
      }),
      base + received,
    );
  }
  function cohort(offset = 0) {
    return db.raw
      .prepare('SELECT * FROM analytics_cohorts WHERE signup_day=?')
      .get(base + offset * day);
  }
  async function tick(days: number) {
    await refresh(bindings, base + days * day);
  }
  return { db, bindings, emit, cohort, tick };
}
void test('ten mature signups project six activations and three paying accounts after raw expiry', async (t) => {
  const { db, bindings, emit, tick, cohort } = fixture(t);
  for (let owner = 1; owner <= 10; owner++) {
    assert.ok(await emit(owner, EVENT.SIGNUP, 1));
    if (owner <= 6) assert.ok(await emit(owner, EVENT.EXTERNAL, day));
    if (owner <= 3) assert.ok(await emit(owner, EVENT.CREDIT, 2 * day));
  }
  assert.ok(await emit(11, EVENT.SIGNUP, 39 * day));
  await expire(bindings, base + 40 * day);
  await tick(40);
  const row = cohort();
  assert.ok(row);
  assert.equal(row.signups, 10);
  assert.equal(row.activated, 6);
  assert.equal(row.activation_eligible, 10);
  assert.equal(row.paid, 3);
  assert.equal(row.paid_eligible, 10);
  assert.equal(row.retained_d1, 6);
  assert.equal(cohort(39)?.activation_eligible, 0);
  assert.equal(cohort(39)?.paid_eligible, 0);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_facts').get()?.n,
    1,
  );
  await tick(40);
  assert.deepEqual(cohort(), row);
});
void test('rolling windows are half open and UTC day retention waits for a complete day', async (t) => {
  const { emit, tick, cohort } = fixture(t);
  for (const owner of [1, 2])
    assert.ok(await emit(owner, EVENT.SIGNUP, day - 1));
  assert.ok(await emit(1, EVENT.EXTERNAL, day));
  assert.ok(await emit(1, EVENT.EXTERNAL, 8 * day - 2));
  assert.ok(await emit(2, EVENT.EXTERNAL, 8 * day - 1));
  assert.ok(await emit(1, EVENT.EXTERNAL, 30 * day));
  assert.ok(await emit(2, EVENT.EXTERNAL, 31 * day));
  assert.ok(await emit(1, EVENT.CREDIT, 31 * day - 2));
  assert.ok(await emit(2, EVENT.CREDIT, 31 * day - 1));
  await tick(1);
  assert.equal(cohort()?.eligible_d1, 0);
  await tick(2);
  assert.equal(cohort()?.retained_d1, 1);
  assert.equal(cohort()?.eligible_d1, 2);
  await tick(7);
  assert.equal(cohort()?.activation_eligible, 0);
  await tick(8);
  assert.equal(cohort()?.activated, 1);
  assert.equal(cohort()?.retained_d7, 2);
  await tick(30);
  assert.equal(cohort()?.eligible_d30, 0);
  assert.equal(cohort()?.paid_eligible, 0);
  await tick(31);
  assert.equal(cohort()?.retained_d30, 1);
  assert.equal(cohort()?.paid, 1);
});
void test('late signup, reordered completions and duplicate credits converge on distinct milestones', async (t) => {
  const { emit, tick, cohort, db } = fixture(t);
  assert.ok(await emit(1, EVENT.EXTERNAL, 2));
  assert.ok(await emit(1, EVENT.CREDIT, 1));
  assert.ok(await emit(1, EVENT.EXTERNAL, day * 2));
  assert.ok(await emit(1, EVENT.CREDIT, day * 3, 30));
  assert.ok(await emit(1, EVENT.SIGNUP, 10, 10, 4 * day));
  await tick(8);
  assert.equal(cohort()?.retained_d1, 0);
  assert.ok(await emit(1, EVENT.EXTERNAL, day, 20, 9 * day));
  assert.ok(await emit(1, EVENT.CREDIT, day * 2, 40, 9 * day));
  assert.ok(await emit(1, EVENT.CREDIT, day * 2, 40, 9 * day));
  assert.ok(await emit(1, EVENT.CREDIT, day * 4, 41, 9 * day));
  await tick(10);
  assert.equal(cohort()?.retained_d1, 1);
  await tick(32);
  assert.equal(cohort()?.repeat_eligible, 1);
  assert.equal(cohort()?.repeated, 1);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_credits').get()?.n,
    2,
  );
});
void test('failed projection rolls back ingestion and a lost commit can be safely retried', async (t) => {
  const { emit, tick, cohort, db } = fixture(t);
  assert.ok(await emit(1, EVENT.SIGNUP, 1));
  db.failNext({ kind: 'statement', marker: 'analytics_activity' });
  assert.equal(await emit(1, EVENT.EXTERNAL, day, 9), false);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_facts').get()?.n,
    1,
  );
  db.failNext({ kind: 'batch', marker: 'analytics_activity' });
  assert.equal(await emit(1, EVENT.EXTERNAL, day, 9), false);
  assert.ok(await emit(1, EVENT.EXTERNAL, day, 9));
  db.failNext({ kind: 'statement', marker: 'analytics_cohorts' });
  await assert.rejects(tick(10));
  await tick(10);
  assert.equal(cohort()?.activated, 1);
  assert.equal(cohort()?.retained_d1, 1);
});
void test('browser cannot assert an external success or an accredited order', async (t) => {
  const { bindings, emit, tick, cohort } = fixture(t);
  assert.ok(await emit(1, EVENT.SIGNUP, 0));
  for (const name of [
    EVENT.EXTERNAL,
    EVENT.CREDIT,
    EVENT.PLAYED,
    EVENT.ORDER,
  ]) {
    assert.equal(
      await receiveBrowser(
        bindings,
        JSON.stringify([
          {
            id: id(1),
            version: VERSION,
            time: base,
            name,
            properties: { provider: 'github' },
          },
        ]),
        origin,
        true,
        base,
      ),
      false,
    );
  }
  assert.ok(await emit(1, EVENT.PLAYED, 1));
  assert.ok(await emit(1, EVENT.ORDER, 1));
  for (const name of [
    'playground_started',
    'order_created',
    'payment_pending',
    'inference_interrupted',
  ])
    assert.equal(await emit(1, name, 1), false);
  await tick(40);
  assert.equal(cohort()?.activated, 0);
  assert.equal(cohort()?.paid, 0);
});
void test('final counts outlive pseudonymous rows and a missed cron without partial overwrite', async (t) => {
  const { db, emit, tick, cohort, bindings } = fixture(t);
  assert.ok(await emit(1, EVENT.SIGNUP, 0));
  assert.ok(await emit(1, EVENT.EXTERNAL, day));
  assert.ok(await emit(1, EVENT.CREDIT, day));
  await tick(120);
  await expire(bindings, base + 120 * day);
  const row = cohort();
  assert.ok(row);
  assert.equal(row.activated, 1);
  assert.equal(row.paid, 1);
  assert.equal(row.repeated, 0);
  for (const table of [
    'analytics_accounts',
    'analytics_activity',
    'analytics_credits',
    'analytics_facts',
  ]) {
    assert.equal(
      db.raw.prepare('SELECT count(*) n FROM ' + table).get()?.n,
      0,
      table,
    );
  }
  assert.ok(!JSON.stringify(row).includes(id(1)));
  await tick(125);
  assert.deepEqual(cohort(), row);
});
void test('upgrade preserves earlier signups but never fabricates coverage for times before measurement', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const directory = new URL('../apps/analytics/migrations/', import.meta.url);
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(file, directory), 'utf8'));
    if (file.startsWith('0000_')) {
      db.prepare('INSERT INTO analytics_facts VALUES (?,?,?,?,?,?)').run(
        VERSION,
        EVENT.SIGNUP,
        base + 2,
        base + 2,
        id(99),
        id(1),
      );
    }
  }
  assert.equal(
    db.prepare('SELECT count(*) n FROM analytics_accounts').get()?.n,
    1,
  );
  assert.equal(
    db.prepare('SELECT covered FROM analytics_accounts').get()?.covered,
    0,
  );
  assert.equal(
    db.prepare('SELECT signup_day FROM analytics_pending').get()?.signup_day,
    base,
  );
});
void test('legacy signups stay visible as missing history without depressing mature rates', async (t) => {
  const { db, emit, tick, cohort } = fixture(t);
  assert.ok(await emit(1, EVENT.SIGNUP, 1));
  assert.ok(await emit(2, EVENT.SIGNUP, 2));
  db.raw
    .prepare('UPDATE analytics_accounts SET covered=0 WHERE owner=?')
    .run(id(2));
  assert.ok(await emit(1, EVENT.EXTERNAL, day));
  assert.ok(await emit(1, EVENT.CREDIT, day));
  await tick(40);
  const row = cohort();
  assert.equal(row?.signups, 2);
  assert.equal(row?.incomplete, 1);
  for (const key of [
    'activated',
    'activation_eligible',
    'paid',
    'paid_eligible',
    'eligible_d1',
    'retained_d1',
    'eligible_d7',
    'eligible_d30',
  ])
    assert.equal(row?.[key], 1, key);
});
void test('orders with no observed signup stay in raw retention and two earliest valid orders survive late signup', async (t) => {
  const { db, emit, cohort, tick } = fixture(t);
  for (const date of [4, 3, 2, 1, 0])
    assert.ok(await emit(1, EVENT.CREDIT, date * day));
  const retained = () =>
    db.raw
      .prepare('SELECT credited FROM analytics_credits ORDER BY credited')
      .all()
      .map((row) => row.credited);
  assert.deepEqual(retained(), []);
  assert.ok(await emit(1, EVENT.SIGNUP, 1, 45, day * 5));
  assert.deepEqual(retained(), [base + day, base + 2 * day]);
  await tick(35);
  assert.equal(cohort()?.repeated, 1);
});
void test('multiple pending days are paged and missed runs do not delete unprocessed partitions', async (t) => {
  const { db, emit, cohort, tick, bindings } = fixture(t);
  for (let owner = 1; owner <= 9; owner++) {
    assert.ok(await emit(owner, EVENT.SIGNUP, owner * day));
    assert.ok(await emit(owner, EVENT.EXTERNAL, (owner + 1) * day));
  }
  for (let index = 0; index < 3; index++) {
    await tick(120);
    await expire(bindings, base + 120 * day);
  }
  assert.equal(
    db.raw.prepare('SELECT COUNT(*) n FROM analytics_pending').get()?.n,
    0,
  );
  for (let offset = 1; offset <= 9; offset++)
    assert.equal(cohort(offset)?.activated, 1);
});
void test('second payment needs a distinct order before its own exact deadline', async (t) => {
  const { emit, tick, cohort } = fixture(t);
  for (const owner of [1, 2, 3]) {
    assert.ok(await emit(owner, EVENT.SIGNUP, 0));
    assert.ok(await emit(owner, EVENT.CREDIT, day + 1, 200 + owner));
    assert.ok(await emit(owner, EVENT.CREDIT, day + 1, 200 + owner));
  }
  assert.ok(await emit(1, EVENT.CREDIT, day + 1));
  assert.ok(await emit(2, EVENT.CREDIT, 31 * day + 1));
  await tick(31);
  assert.equal(cohort()?.repeat_eligible, 0);
  await tick(32);
  assert.equal(cohort()?.repeat_eligible, 3);
  assert.equal(cohort()?.repeated, 1);
});
void test('cohort rates distinguish a measured zero from unavailable denominators', async (t) => {
  const { emit, tick, db } = fixture(t);
  for (let owner = 1; owner <= 10; owner++) {
    assert.ok(await emit(owner, EVENT.SIGNUP, 0));
    if (owner <= 6) assert.ok(await emit(owner, EVENT.EXTERNAL, day));
    if (owner <= 3) assert.ok(await emit(owner, EVENT.CREDIT, day));
  }
  const rates = () =>
    db.raw.prepare('SELECT * FROM analytics_cohort_rates').get();
  await tick(2);
  assert.equal(rates()?.activation_7d, null);
  assert.equal(rates()?.retention_d1, 0.6);
  assert.equal(rates()?.retention_d7, null);
  await tick(40);
  assert.equal(rates()?.activation_7d, 0.6);
  assert.equal(rates()?.paid_30d, 0.3);
  assert.equal(rates()?.repeat_30d, 0);
  assert.equal(rates()?.retention_d7, 0);
  assert.equal(rates()?.retention_d30, 0);
});
void test('projection cleanup failure cannot retain expired raw events', async (t) => {
  const { db, bindings, emit } = fixture(t);
  assert.ok(await emit(1, EVENT.SESSION, 0));
  db.failNext({ kind: 'statement', marker: 'analytics_accounts' });
  await assert.rejects(expire(bindings, base + 40 * day));
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_facts').get()?.n,
    0,
  );
});

for (const offset of [0, 90]) {
  void test(
    'withdrawal requeues only closed signup days for surviving accounts at D' +
      offset,
    async (t) => {
      const { bindings, emit, tick, cohort } = fixture(t);
      for (let owner = 1; owner <= 11; owner++) {
        assert.ok(await emit(owner, EVENT.SIGNUP, 1));
        assert.ok(await emit(owner, EVENT.EXTERNAL, 2));
      }
      await tick(offset);
      const now = base + offset * day + 4;
      assert.ok(await forget(bindings, id(11), now));
      assert.ok(await forget(bindings, id(11), now));
      await tick(offset);
      if (offset === 0) {
        assert.equal(cohort(), undefined);
        const open = await readDashboard(
          { ...bindings, REPORTS_ENABLED: '1' },
          'reader-42',
          base + day,
        );
        assert.deepEqual(open?.cohorts, []);
        await tick(1);
      }
      assert.equal(cohort()?.signups, 10);
      assert.equal(cohort()?.through, base + Math.max(1, offset) * day);
      if (offset === 90) {
        assert.equal(cohort()?.activated, 10);
        await expire(bindings, now + day);
        assert.equal(cohort()?.signups, 10);
      }
    },
  );
}
