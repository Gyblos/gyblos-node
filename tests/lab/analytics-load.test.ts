import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  operatorDashboard,
  prepareDashboard,
  readDashboard,
  receiveFacts,
} from '@gyblos/analytics/app';
import { record } from '@gyblos/gateway/contract';
import {
  gatewayReport,
  gatewayTotals,
  prepareGateway,
} from '@gyblos/gateway/operator';
import worker from '@gyblos/gateway/worker';

import { day } from '../support/analytics-market';
import { createSqliteCreditsD1 } from '../support/free-credits-d1';

const sizes = [3072, 100_000, 1_000_000, 10_000_000];
const users = 100;
function stores(t: TestContext, n: number) {
  const root = mkdtempSync(join(tmpdir(), 'analytics-load-'));
  const open: DatabaseSync[] = [];
  t.after(() => {
    try {
      for (const db of open) db.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  const free = statfsSync(root);
  assert.ok(
    free.bavail * free.bsize > n * 1700,
    'Insufficient scratch space for the selected volume',
  );
  const store = (app: string) => {
    const db = new DatabaseSync(join(root, app + '.db'));
    open.push(db);
    db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-16384; PRAGMA temp_store=FILE; PRAGMA foreign_keys=ON',
    );
    return createSqliteCreditsD1(
      new URL('../../apps/' + app + '/migrations/', import.meta.url),
      db,
    );
  };
  const gateway = store('gateway');
  const analytics = store('analytics');
  const bytes = () =>
    open.reduce(
      (sum, db) =>
        sum +
        Number(
          db
            .prepare(
              'SELECT page_count*page_size bytes FROM pragma_page_count,pragma_page_size',
            )
            .get()?.bytes,
        ),
      0,
    );
  return { gateway, analytics, bytes };
}
function seed(db: DatabaseSync, n: number, at: number) {
  const names = Array.from({ length: users }, (_, index) => String(index + 1));
  const add = db.prepare('INSERT INTO user VALUES(?,?,?,1,NULL,?,?)');
  const member = db.prepare('INSERT INTO product_members VALUES(?,?,?)');
  for (const id of names) {
    add.run(id, id, 'synthetic-' + id, at - day, at - day);
    member.run(id, crypto.randomUUID(), at);
  }
  const step = 100_000;
  const insert =
    db.prepare(`WITH RECURSIVE series(n) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT n+1 FROM series WHERE n<?)
 INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency)
 SELECT printf('fixture-%010d',n),CAST(n%${users}+1 AS TEXT),CASE WHEN n%7=0 THEN 'playground' ELSE 'fixture' END,'openai','mini','ok',?+CAST(n/512 AS INTEGER),5 FROM series`);
  for (let offset = 0; offset < n; offset += step)
    insert.run(offset, Math.min(offset + step, n) - 1, at);
  return JSON.stringify(names);
}

void test('a file-backed delivery burst matches both migrated stores and the private operator measurements', async (t) => {
  const n = Number(process.env.GYBLOS_ANALYTICS_LOAD ?? sizes[0]);
  assert.ok(sizes.includes(n), 'Select one of the documented synthetic sizes');
  const { gateway, analytics, bytes } = stores(t, n);
  const now = Date.now();
  const at = now - (now % day) - day;
  const accounts = seed(gateway.raw, n, at);
  const limiter = { limit: async () => ({ success: true }) };
  const receiver = {
    ANALYTICS_DB: analytics,
    ANALYTICS_ENABLED: '1',
    REPORTS_ENABLED: '1',
    ANALYTICS_LIMITER: limiter,
  };
  const messages: string[] = [];
  let batches = 0;
  let largest = 0;
  const env = {
    DB: gateway,
    AUTH_SECRET: '',
    BYOK_MASTER: '',
    ACCOUNTS: '[]',
    ORIGIN: '',
    API_ORIGIN: '',
    ANALYTICS_ACCOUNTS: accounts,
    PRODUCT_ANALYTICS: '1',
    ANALYTICS_LIMITER: limiter,
    ANALYTICS_QUEUE: {
      send: async (message: string) => {
        messages.push(message);
      },
    },
    ANALYTICS_EVENTS: { submit: async () => assert.fail() },
    ANALYTICS_FACTS: {
      forget: async () => assert.fail(),
      submitBatch: async (body: string) => {
        batches++;
        largest = Math.max(largest, Buffer.byteLength(body));
        return receiveFacts(receiver, body, Date.now());
      },
    },
  };
  const start = performance.now();
  const durations: number[] = [];
  const samples = () => durations.length;
  await worker.scheduled(
    { cron: '*/5 * * * *' },
    {
      ...env,
      LOGIN_LIMITER: limiter,
      HOSTS: { getByName: () => assert.fail() },
      ASSETS: { fetch: () => assert.fail() },
    },
  );
  durations.push(performance.now() - start);
  while (messages.length) {
    assert.ok(samples() <= Math.ceil(n / 1024) + 1);
    const before = performance.now();
    await worker.queue({ messages: [{ body: messages.shift() }] }, env);
    durations.push(performance.now() - before);
    if (samples() % 500 === 0)
      t.diagnostic(
        'Delivery progress ' +
          samples() +
          ' ' +
          batches +
          ' in ' +
          Math.ceil(performance.now() - start) +
          ' ms',
      );
    await setImmediate();
  }
  const end = performance.now();
  const sent = await gatewayTotals(gateway, now, 7, env);
  const measured = performance.now();
  const received = await readDashboard(receiver, 'reader-01', now);
  const done = performance.now();
  assert.equal(sent.health?.volume?.total, n);
  assert.equal(sent.health.volume.acknowledged, n);
  assert.equal(received?.delivery?.total, n);
  assert.equal(received.delivery.duplicates, 0);
  assert.equal(received.delivery.fingerprint, sent.health.volume.fingerprint);
  assert.equal(
    gateway.raw
      .prepare('SELECT count(*) n FROM product_deliveries WHERE sent IS NULL')
      .get()?.n,
    0,
  );
  assert.equal(
    analytics.raw.prepare('SELECT count(*) n FROM analytics_activity').get()?.n,
    users,
  );
  const operator = { ...env, REPORTS_ENABLED: '1' };
  const prepareStart = performance.now();
  await prepareGateway(operator, now);
  const prepared = performance.now();
  await prepareDashboard(receiver, now);
  const ready = performance.now();
  const reads: number[] = [];
  for (const days of [7, 14, 7, 14, 7, 14]) {
    const before = performance.now();
    const source: unknown = await gatewayReport(operator, now, days);
    const dest = await operatorDashboard(receiver, 'reader-01', now, days);
    reads.push(Math.ceil(performance.now() - before));
    assert.ok(
      record(source) && record(source.health) && record(source.health.volume),
    );
    assert.ok(record(dest) && record(dest.delivery));
    assert.equal(source.health.volume.total, n);
    assert.equal(dest.delivery.total, n);
    assert.equal(
      source.health.volume.fingerprint,
      sent.health.volume.fingerprint,
    );
    assert.equal(dest.delivery.fingerprint, sent.health.volume.fingerprint);
    if (n >= 100_000) {
      assert.equal(source.preparedAt, now);
      assert.equal(dest.preparedAt, now);
    }
  }
  assert.equal(
    analytics.raw.prepare('SELECT count(*) n FROM analytics_reads').get()?.n,
    1 + reads.length,
  );
  assert.ok(largest <= 16384);
  assert.equal(batches, Math.ceil(n / 64));
  durations.sort((a, b) => a - b);
  const rank = (p: number) =>
    Math.ceil(durations[Math.ceil(samples() * p) - 1] ?? 0);
  t.diagnostic(
    JSON.stringify({
      n,
      batches,
      invocations: samples(),
      durationMs: Math.ceil(end - start),
      eventsPerSecond: Math.floor((1000 * n) / (end - start)),
      msPerInvocation: [rank(0.5), rank(0.9), rank(0.95), rank(0.99)],
      gatewayReportMs: Math.ceil(measured - end),
      receiverReportMs: Math.ceil(done - measured),
      preparationMs: [
        Math.ceil(prepared - prepareStart),
        Math.ceil(ready - prepared),
      ],
      pairedReadsMs: reads,
      largest,
      storedBytes: bytes(),
      rssKiB: process.resourceUsage().maxRSS,
    }),
  );
});
