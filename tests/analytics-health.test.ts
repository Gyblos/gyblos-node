import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { expire, readDashboard } from '@gyblos/analytics/app';
import { gatewayTotals } from '@gyblos/gateway/operator';
import worker from '@gyblos/gateway/worker';
import { EVENT } from '@gyblos/sdk-analytics';

import { operator } from './support/analytics-admin';
import { config, day, hour } from './support/analytics-market';
import { journey } from './support/gateway-journey';

async function fixture(t: TestContext, people = 10, volume = 10) {
  const f = await journey(t);
  const env = Object.assign(f.enable(), config);
  const db = f.db.raw;
  const now = Date.now();
  const through = now - (now % day);
  const at = through - day;
  const users = db.prepare('INSERT INTO user VALUES(?,?,?,1,NULL,?,?)');
  const members = db.prepare('INSERT INTO product_members VALUES(?,?,?)');
  for (let i = 1; i <= people; i++) {
    users.run('test-' + i, String(i), 'private-' + i, at, at);
    members.run('test-' + i, crypto.randomUUID(), at);
  }
  db.prepare(
    `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<?)
 INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency)
 SELECT 'canary-'||n,'test-'||CAST(n%?+1 AS INTEGER),'private-id','openai','mini','ok',?,5 FROM ids`,
  ).run(volume, people, at);
  const gateway = () => gatewayTotals(f.db, Date.now(), 7, env);
  const analytics = () =>
    readDashboard(
      { ...f.source, REPORTS_ENABLED: '1' },
      'reader-42',
      Date.now(),
    );
  const show = await operator();
  const page = async () => {
    const response = await show('/', analytics, async () => ({
      ...(await gateway()),
      asOf: Date.now(),
    }));
    assert.equal(response.status, 200);
    return response.text();
  };
  return { ...f, env, at, through, analytics, gateway, page };
}

void test('Data Health matches stable consented sources, ignores interrupted streams and holds the exact UTC boundary for tomorrow', async (t) => {
  const f = await fixture(t);
  f.db.raw
    .prepare(
      `INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) VALUES
 ('cutoff','test-1','k','openai','mini','ok',?,1),('cancel','test-2','k','openai','mini','cancelled',?,0),
 ('cut','test-3','k','openai','mini','interrupted',?,0),('play','test-4','playground','openai','mini','ok',?,10)`,
    )
    .run(f.through - 1, f.at, f.at, f.at);
  await f.cron();
  const g = await f.gateway();
  const a = await f.analytics();
  assert.equal(g.health?.volume?.total, 21);
  assert.equal(g.health.volume.staged, 21);
  assert.equal(g.health.volume.acknowledged, 21);
  assert.equal(a?.delivery?.total, 21);
  assert.equal(a.delivery.late, 21);
  assert.equal(a.delivery.duplicates, 0);
  assert.equal(a.delivery.fingerprint, g.health.volume.fingerprint);
  assert.ok(g.health.scanned);
  const html = await f.page();
  assert.match(html, /Data Health/);
  assert.match(html, /Delivery matched/);
  assert.match(html, /100(?:\.0+)?%/);
  assert.doesNotMatch(html, /canary-|private-id|test-1|[a-f0-9]{64}/u);
});

void test('a lost acknowledgement remains pending until replay and counts duplicate operations separately from coverage', async (t) => {
  const f = await fixture(t);
  f.lose(true);
  await f.cron();
  const before = await f.gateway();
  assert.equal(before.health?.volume?.acknowledged, 0);
  const pending = await f.page();
  assert.match(pending, /Delivery pending/);
  assert.match(pending, /Pending delivery<\/[^>]+><[^>]+>20</);
  assert.match(pending, /Coverage/);
  f.lose(false);
  await f.cron();
  const data = await f.analytics();
  assert.equal(data?.delivery?.total, 20);
  assert.equal(data.delivery.duplicates, 20);
  assert.equal((await f.gateway()).health?.volume?.acknowledged, 20);
  assert.match(await f.page(), /Delivery matched/);
});

void test('Data Health catches missing rows and equal-volume timestamp drift without sending actor IDs to the operator', async (t) => {
  const f = await fixture(t);
  await f.cron();
  f.dbAnalytics
    .prepare('UPDATE analytics_facts SET occurred=occurred+7 WHERE name=?')
    .run(EVENT.EXTERNAL);
  assert.match(await f.page(), /Delivery mismatch/);
  f.dbAnalytics
    .prepare('DELETE FROM analytics_facts WHERE name=?')
    .run(EVENT.EXTERNAL);
  const html = await f.page();
  assert.match(html, /Delivery mismatch/);
  assert.match(html, /50(?:\.0+)?%/);
  const digest = (await f.gateway()).health?.volume?.fingerprint;
  assert.ok(digest);
  assert.ok(!html.includes(digest));
});

void test('a substituted operation on an identical account, timestamp and event cannot impersonate a single expected call', async (t) => {
  const f = await fixture(t);
  await f.cron();
  assert.match(await f.page(), /Delivery matched/);
  f.dbAnalytics
    .prepare(
      'UPDATE analytics_facts SET operation=? WHERE rowid=(SELECT rowid FROM analytics_facts WHERE name=? LIMIT 1)',
    )
    .run(crypto.randomUUID(), EVENT.EXTERNAL);
  const page = await f.page();
  assert.match(page, /Delivery mismatch/);
  assert.match(page, /100%/);
});
void test('the ten-account rule applies to independently counted coverage at each source', async (t) => {
  const f = await fixture(t, 9, 100);
  await f.cron();
  assert.equal((await f.gateway()).health?.volume, null);
  assert.ok(!(await f.analytics())?.delivery);
  const page = await f.page();
  assert.match(page, /Delivery unverified/);
  assert.doesNotMatch(page, /Delivery matched/);
});

void test('history lost at expiry stays visible after the outbox empties, including a prolonged scanner outage', async (t) => {
  const f = await fixture(t);
  f.setOutage(true);
  await f.cron();
  const expired = Date.now() - 31 * day;
  f.db.raw.prepare('UPDATE product_deliveries SET occurred=?').run(expired);
  f.setOutage(false);
  await f.cron();
  const data = await f.gateway();
  assert.ok(data.health?.gap);
  assert.match(await f.page(), /Source history gap/);
  f.db.raw
    .prepare('UPDATE product_progress SET gap=NULL,scanned=?')
    .run(expired);
  await f.cron();
  assert.ok((await f.gateway()).health?.gap);
  f.db.raw
    .prepare('UPDATE product_progress SET gap=NULL,scanned=?')
    .run(Date.now() - 2 * hour);
  assert.match(await f.page(), /Scanner overdue/);
  f.db.raw
    .prepare('UPDATE product_progress SET gap=NULL,scanned=NULL,checked=?')
    .run(expired);
  await f.cron();
  assert.ok(
    (await f.gateway()).health?.gap,
    'legacy progress before the retention boundary must warn',
  );
});

void test('a source sweep lost before the UTC request cutoff warns even inside thirty rolling days', async (t) => {
  const f = await fixture(t);
  await f.cron();
  const oldest = f.through - 29 * day;
  const set = f.db.raw.prepare(
    'UPDATE product_progress SET gap=NULL,scanned=?,checked=?',
  );
  set.run(oldest, oldest);
  await f.cron();
  assert.equal((await f.gateway()).health?.gap, null);
  for (const scan of [oldest - 1, null]) {
    set.run(scan, oldest - 1);
    await f.cron();
    assert.ok((await f.gateway()).health?.gap);
    assert.match(await f.page(), /Source history gap/);
  }
});

void test('one bounded five-minute cleanup expires a uniform ten-million-event day at the 30-day cutoff', async (t) => {
  const f = await fixture(t);
  const now = Date.now();
  const cutoff = now - 30 * day;
  const interval = Math.ceil(10_000_000 / (24 * 12));
  f.dbAnalytics
    .prepare(
      `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<?)
 INSERT INTO analytics_facts(owner,name,operation,occurred,received,version)
 SELECT ?,?,printf('synthetic-%d',n),?,?+CASE WHEN n>? THEN 1 ELSE 0 END,1 FROM ids`,
    )
    .run(
      interval + 1,
      crypto.randomUUID(),
      EVENT.EXTERNAL,
      cutoff,
      cutoff,
      interval,
    );
  await expire(f.source, now);
  const remaining = f.dbAnalytics
    .prepare('SELECT count(*) n,min(received) first FROM analytics_facts')
    .get();
  assert.equal(remaining?.n, 1);
  assert.equal(remaining?.first, cutoff + 1);
});
void test('a backlog at one timestamp advances a bounded row cursor and revisits delayed successes without duplicate effects', async (t) => {
  const f = await fixture(t, 10, 3370);
  const messages: string[] = [];
  const env = Object.assign(f.env, {
    ANALYTICS_QUEUE: {
      send: async (message: string) => {
        messages.push(message);
      },
    },
  });
  await f.cron();
  const cursor = () => f.db.raw.prepare('SELECT * FROM product_progress').get();
  const first = Number(cursor()?.position);
  assert.ok(first >= 1024);
  await worker.queue({ messages: [{ body: messages[0] }] }, env);
  assert.ok(Number(cursor()?.position) > first);
  for (let i = 1; i < messages.length && i < 10; i++)
    await worker.queue({ messages: [{ body: messages[i] }] }, env);
  assert.equal(cursor()?.position, 0);
  assert.equal(f.facts().filter((r) => r.name === EVENT.EXTERNAL).length, 3370);
  f.db.raw
    .prepare(
      "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) VALUES('late','test-1','k','openai','mini','ok',?,1)",
    )
    .run(f.at);
  f.db.raw.exec('UPDATE product_progress SET checked=0');
  await f.cron();
  assert.equal(f.facts().filter((r) => r.name === EVENT.EXTERNAL).length, 3371);
  assert.equal((await f.analytics())?.delivery?.duplicates, 0);
});
