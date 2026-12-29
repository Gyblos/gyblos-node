import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  forget,
  operatorDashboard,
  prepareDashboard,
} from '@gyblos/analytics/app';
import { gatewayReport, prepareGateway } from '@gyblos/gateway/operator';
import { EVENT } from '@gyblos/sdk-analytics';

import { operator } from './support/analytics-admin';
import { day, hour } from './support/analytics-market';
import { asMap } from './support/gateway';
import { journey } from './support/gateway-journey';

const now = Date.now();
const through = now - (now % day);
const start = through - day;
const consent = '/api/console/analytics/consent';
const first =
  'WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<50001) ';

async function data(t: TestContext) {
  const f = await journey(t);
  const gateway = { ...f.enable(), REPORTS_ENABLED: '1' };
  const receiver = { ...f.source, REPORTS_ENABLED: '1' };
  const visitor = await f.visit();
  const { revision } = await asMap(
    await f.request(consent, undefined, visitor),
  );
  const cookie = await f.signin(visitor);
  const row = f.db.raw
    .prepare('SELECT owner,person FROM product_members LIMIT 1')
    .get();
  assert.ok(
    row && typeof row.owner === 'string' && typeof row.person === 'string',
  );
  const owner = row.owner;
  const person = row.person;
  const seed = () => {
    f.db.raw
      .prepare(
        first +
          "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'sensitive-'||n,?,'private','openai','mini','ok',?,5 FROM series",
      )
      .run(owner, start);
    f.dbAnalytics
      .prepare(
        first +
          "INSERT INTO analytics_facts(owner,name,operation,occurred,received,version) SELECT ?,?,'sensitive-'||n,?,?,1 FROM series",
      )
      .run(person, EVENT.EXTERNAL, start, start);
  };
  const preview = async (days = 7, at = now) =>
    operatorDashboard(receiver, 'reader-01', at, days);
  const network = async (days = 7, at = now) =>
    gatewayReport(gateway, at, days);
  const warm = async () => {
    await prepareGateway(gateway, now);
    await prepareDashboard(receiver, now);
  };
  const withdraw = () =>
    f.request(
      consent,
      { enabled: false, revision },
      cookie,
      '',
      f.env.ORIGIN,
      '',
    );
  const reads = () =>
    f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_reads').get()?.n;
  return {
    ...f,
    gateway,
    receiver,
    person,
    preview,
    network,
    warm,
    seed,
    withdraw,
    reads,
  };
}

void test('large private windows prepare independently of dashboard reads and keep the operator audit on every cache hit', async (t) => {
  const f = await data(t);
  f.seed();
  await f.warm();
  assert.equal(f.reads(), 0);
  for (const db of [f.db.raw, f.dbAnalytics]) {
    const rows = db.prepare('SELECT payload FROM prepared_reports').all();
    assert.equal(rows.length, 2);
    assert.doesNotMatch(
      JSON.stringify(rows),
      /sensitive-|reader-01|synthetic-|session_token/,
    );
    assert.ok(!JSON.stringify(rows).includes(f.person));
  }
  const view = await operator();
  for (const days of [7, 14]) {
    const page = await view(
      '/?days=' + days,
      () => f.preview(days, now + 1),
      () => f.network(days, now + 1),
    );
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Prepared at/);
  }
  assert.equal(f.reads(), 2);
  assert.equal(
    await operatorDashboard(f.receiver, 'reader-invalid', now, 7),
    null,
  );
  assert.equal(f.reads(), 2);
  assert.equal(
    await gatewayReport({ ...f.gateway, ANALYTICS_ACCOUNTS: '[]' }, now, 7),
    null,
  );
  assert.equal(
    await gatewayReport({ ...f.gateway, REPORTS_ENABLED: '0' }, now, 7),
    null,
  );
  assert.equal(await f.network(14, now + hour), null);
  assert.equal(await f.preview(14, now + hour), null);
  assert.equal(await f.preview(7, through + day), null);
});

void test('live and prepared gateway reads both report the current erasure backlog without awaiting a refresh', async (t) => {
  const f = await data(t);
  const status = async (value: boolean) => {
    for (const days of [7, 14]) {
      const result = await f.network(days);
      assert.deepEqual(result?.queue, { lagging: false, erasing: value });
    }
  };
  const change = () =>
    f.db.raw
      .prepare('INSERT INTO product_removals(reference,requested) VALUES(?,?)')
      .run(crypto.randomUUID(), now - 2 * hour);
  await status(false);
  change();
  await status(true);
  f.db.raw.exec('DELETE FROM product_removals');
  f.seed();
  await f.warm();
  await status(false);
  change();
  await status(true);
});

void test('erasure invalidates prepared aggregates in both stores and blocks stale results, including after a failed audit', async (t) => {
  const f = await data(t);
  f.seed();
  await f.warm();
  f.receiver.ANALYTICS_DB.failNext({
    kind: 'statement',
    marker: 'INSERT INTO analytics_reads',
  });
  await assert.rejects(f.preview());
  assert.equal((await f.withdraw()).status, 200);
  assert.equal(await f.network(), null);
  assert.ok(await forget(f.receiver, f.person, now));
  assert.equal(
    f.dbAnalytics.prepare('SELECT count(*) n FROM prepared_reports').get()?.n,
    0,
  );
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM prepared_reports').get()?.n,
    0,
  );
});

void test('an erasure during preparation revokes the in-flight write before it can restore the earlier population', async (t) => {
  const f = await data(t);
  f.seed();
  const db = f.receiver.ANALYTICS_DB;
  const marker = 'sum(replays)';
  let wake: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    wake = resolve;
  });
  db.holdReads(marker, 2);
  const source = {
    ...f.receiver,
    ANALYTICS_DB: {
      ...db,
      prepare(sql: string) {
        if (sql.includes(marker)) wake();
        return db.prepare(sql);
      },
    },
  };
  const building = prepareDashboard(source, now);
  try {
    await Promise.race([
      reached,
      building.then(() => assert.fail('expected suspended preparation')),
    ]);
    assert.ok(await forget(f.receiver, f.person, now));
  } finally {
    await db.prepare('SELECT sum(replays) FROM analytics_facts WHERE 0').all();
    await building;
  }
  assert.equal(
    f.dbAnalytics.prepare('SELECT count(*) n FROM prepared_reports').get()?.n,
    0,
  );
});

void test('a single preparation reuses the closed-day integrity checks for both periods and skips duplicate cron claims', async (t) => {
  const f = await data(t);
  f.seed();
  let fromGateway = 0;
  let fromAnalytics = 0;
  const source = f.gateway.DB;
  const db = f.receiver.ANALYTICS_DB;
  const gateway = {
    ...f.gateway,
    DB: {
      prepare(sql: string) {
        if (sql.includes('SELECT e.owner owner,e.name name')) fromGateway++;
        return source.prepare(sql);
      },
      batch: source.batch.bind(source),
    },
  };
  const receiver = {
    ...f.receiver,
    ANALYTICS_DB: {
      ...db,
      prepare(sql: string) {
        if (sql.includes('sum(replays)')) fromAnalytics++;
        return db.prepare(sql);
      },
    },
  };
  await Promise.all([
    prepareGateway(gateway, now),
    prepareGateway(gateway, now),
    prepareDashboard(receiver, now),
    prepareDashboard(receiver, now),
  ]);
  assert.deepEqual([fromGateway, fromAnalytics], [1, 1]);
  for (const days of [7, 14]) {
    assert.ok(await f.preview(days));
    assert.ok(await f.network(days));
  }
});

void test('a failed refresh preserves the audited report only for the remainder of its original lifetime', async (t) => {
  const f = await data(t);
  f.seed();
  const initial = through + hour;
  await prepareDashboard(f.receiver, initial);
  const later = initial + 10 * 60_000;
  f.receiver.ANALYTICS_DB.failNext({
    kind: 'statement',
    marker: 'SELECT signup_day,through',
  });
  await assert.rejects(
    prepareDashboard(f.receiver, later),
    /Preparation failed/,
  );
  const saved = f.dbAnalytics
    .prepare('SELECT checked FROM prepared_reports WHERE days=7')
    .get();
  assert.equal(saved?.checked, initial);
  assert.ok(await f.preview(7, later));
  assert.equal(await f.preview(7, initial + 16 * 60_000), null);
});

void test('a failed second write cannot present different refresh times for the two periods', async (t) => {
  const f = await data(t);
  f.seed();
  const initial = through + hour;
  await prepareDashboard(f.receiver, initial);
  f.dbAnalytics.exec(
    "CREATE TRIGGER stop_last_period BEFORE UPDATE OF payload ON prepared_reports WHEN NEW.days=14 BEGIN SELECT RAISE(ABORT,'test'); END",
  );
  const second = initial + 10 * 60_000;
  await assert.rejects(
    prepareDashboard(f.receiver, second),
    /Preparation failed/,
  );
  for (const days of [7, 14]) {
    const saved = f.dbAnalytics
      .prepare('SELECT checked,claimed FROM prepared_reports WHERE days=?')
      .get(days);
    assert.equal(saved?.checked, initial);
    assert.equal(saved?.claimed, initial);
  }
  f.dbAnalytics.exec('DROP TRIGGER stop_last_period');
  await prepareDashboard(f.receiver, second);
  for (const days of [7, 14]) {
    const saved = f.dbAnalytics
      .prepare('SELECT checked FROM prepared_reports WHERE days=?')
      .get(days);
    assert.equal(saved?.checked, second);
  }
});

void test('small private windows remain live without a prewarming requirement and reject invalid ranges', async (t) => {
  const f = await data(t);
  await f.warm();
  for (const db of [f.db.raw, f.dbAnalytics])
    assert.equal(
      db.prepare('SELECT count(*) n FROM prepared_reports').get()?.n,
      0,
    );
  assert.ok(await f.network());
  assert.ok(await f.preview());
  assert.equal(await f.network(8), null);
  assert.equal(await f.preview(8), null);
});
