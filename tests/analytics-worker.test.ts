import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

import {
  expire,
  refresh,
  type Bindings,
  type readDashboard,
} from '@gyblos/analytics/app';
import {
  createBrowser,
  createServer,
  EVENT,
  VERSION,
} from '@gyblos/sdk-analytics';

interface Writers {
  REPORTS: {
    read: (operator: string) => ReturnType<typeof readDashboard>;
  };
  CLICKS: {
    submit(
      body: string,
      origin: string,
      consent: boolean,
      visit?: string,
    ): Promise<boolean>;
  };
  FACTS: {
    submit(body: string): Promise<boolean>;
    submitBatch(body: string): Promise<boolean>;
    forget(reference: string): Promise<boolean>;
  };
}

async function checkClientReports(
  { CLICKS, FACTS, REPORTS }: Writers,
  db: Awaited<ReturnType<Miniflare['getD1Database']>>,
  origin: string,
) {
  const time = Date.now();
  const yesterday = time - 86400000;
  const linked = Array.from({ length: 10 }, () => ({
    owner: crypto.randomUUID(),
    operation: crypto.randomUUID(),
    name: EVENT.VISIT,
    version: VERSION,
    time: yesterday,
  }));
  assert.ok(await FACTS.submitBatch(JSON.stringify(linked)));
  for (const [index, visit] of linked.entries()) {
    const item = JSON.stringify([
      {
        name: EVENT.RESPONSE,
        id: crypto.randomUUID(),
        version: VERSION,
        time,
        properties: {
          streamed: true,
          outcome: 'complete',
          firstTextMs: index,
          durationMs: index + 10,
        },
      },
    ]);
    assert.equal(await CLICKS.submit(item, origin, true), false);
    assert.ok(await CLICKS.submit(item, origin, true, visit.operation));
    assert.ok(await CLICKS.submit(item, origin, true, visit.operation));
  }
  await db
    .prepare('UPDATE analytics_intents SET occurred=? WHERE name=?')
    .bind(yesterday, EVENT.RESPONSE)
    .run();
  const read = async () => (await REPORTS.read('reader-01'))?.period.client;
  const summary = await read();
  assert.deepEqual(summary?.text, {
    accounts: 10,
    samples: 10,
    p50: 4,
    p90: 8,
    p95: 9,
    p99: 9,
  });
  const visit = linked[0];
  assert.ok(visit);
  assert.ok(await FACTS.forget(visit.operation));
  assert.equal(await read(), null);
}

void test('workerd exposes only private service bindings and D1 rejects conflicting batches atomically', async (t) => {
  const bundle = await build({
    entryPoints: [
      fileURLToPath(import.meta.resolve('@gyblos/analytics/worker')),
    ],
    bundle: true,
    write: false,
    external: ['cloudflare:*'],
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'browser'],
    format: 'esm',
  });
  const file = bundle.outputFiles[0];
  assert.ok(file);
  const origin = 'https://console.example';
  const name = 'analytics';
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      host: '127.0.0.1',
      workers: [
        {
          name,
          modules: true,
          script: file.text,
          compatibilityDate: '2026-10-01',
          d1Databases: ['ANALYTICS_DB'],
          bindings: {
            REPORTS_ENABLED: '1',
            ANALYTICS_ENABLED: '1',
            ANALYTICS_ORIGIN: origin,
          },
          ratelimits: {
            ANALYTICS_LIMITER: {
              namespace_id: '1',
              simple: { limit: 300, period: 60 },
            },
          },
        },
        {
          name: 'host',
          modules: true,
          script: 'export default {}',
          compatibilityDate: '2026-10-01',
          serviceBindings: {
            REPORTS: { name, entrypoint: 'OperatorReports' },
            CLICKS: { name, entrypoint: 'BrowserEvents' },
            FACTS: { name, entrypoint: 'ServerFacts' },
          },
        },
      ],
    }),
  );
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('ANALYTICS_DB', name);
  const dir = new URL('../apps/analytics/migrations/', import.meta.url);
  for (const migration of readdirSync(dir)
    .filter((path) => path.endsWith('.sql'))
    .sort()) {
    for (const sql of readFileSync(new URL(migration, dir), 'utf8')
      .split(';')
      .filter((statement) => statement.trim()))
      await db.prepare(sql).run();
  }
  const writers = await runtime.getBindings<Writers>('host');
  const { REPORTS, CLICKS, FACTS } = writers;
  assert.equal(await REPORTS.read('invalid'), null);
  assert.deepEqual((await REPORTS.read('reader-01'))?.cohorts, []);
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_reads').first('n'),
    1,
  );
  const time = Date.now();
  const item = {
    version: VERSION,
    time,
    id: crypto.randomUUID(),
    name: EVENT.LOGIN,
    properties: { provider: 'github' },
  };
  const event = {
    version: VERSION,
    time,
    owner: crypto.randomUUID(),
    operation: crypto.randomUUID(),
    name: EVENT.SIGNUP,
  };
  const body = JSON.stringify([item]);
  const fact = JSON.stringify(event);
  const response = await runtime.dispatchFetch(origin, {
    method: 'POST',
    body: fact,
  });
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
  assert.equal(await CLICKS.submit(fact, origin, true), false);
  assert.equal(await FACTS.submit(body), false);
  assert.equal(await CLICKS.submit(body, origin, false), false);
  assert.equal(await CLICKS.submit(body, origin, true), true);
  assert.equal(await CLICKS.submit(body, origin, true), true);
  assert.equal(
    await CLICKS.submit(
      JSON.stringify([
        { ...item, id: crypto.randomUUID() },
        { ...item, time: time - 1 },
      ]),
      origin,
      true,
    ),
    false,
  );
  assert.equal(await FACTS.submit(fact), true);
  assert.equal(await FACTS.submit(fact), true);
  assert.equal(
    await FACTS.submit(
      JSON.stringify({ ...event, operation: crypto.randomUUID() }),
    ),
    false,
  );
  assert.equal(
    await db.prepare('SELECT COUNT(*) AS n FROM analytics_intents').first('n'),
    1,
  );
  assert.equal(
    await db.prepare('SELECT COUNT(*) AS n FROM analytics_facts').first('n'),
    1,
  );

  const browser = createBrowser({
    consent: () => true,
    id: () => item.id,
    now: () => time,
    send: (payload) => CLICKS.submit(payload, origin, true),
  });
  browser.track(EVENT.LOGIN, { provider: 'github' });
  await browser.flush();
  assert.equal(browser.losses().failed, 0);
  assert.equal(
    await db.prepare('SELECT COUNT(*) AS n FROM analytics_intents').first('n'),
    1,
  );
  const visit = crypto.randomUUID();
  const owner = crypto.randomUUID();
  const linked = JSON.stringify([
    { ...event, owner, name: EVENT.VISIT, operation: visit },
    { ...event, owner, operation: crypto.randomUUID() },
  ]);
  const click = JSON.stringify([{ ...item, id: crypto.randomUUID() }]);
  assert.equal(await CLICKS.submit(click, origin, true, visit), true);
  assert.equal(await FACTS.submitBatch(linked), true);
  assert.equal(await FACTS.submitBatch(linked), true);
  assert.equal(await FACTS.forget(owner), true);
  assert.equal(await FACTS.forget(visit), true);
  assert.equal(await FACTS.submitBatch(linked), false);
  assert.equal(await CLICKS.submit(click, origin, true, visit), false);
  const owners = [event.owner, crypto.randomUUID()];
  const sessions = owners.map((owner) => ({
    owner,
    operation: crypto.randomUUID(),
  }));
  const outcomes = await Promise.all(
    sessions.map(({ owner, operation }) =>
      createServer({
        owner,
        now: () => time,
        sink: (accepted) => FACTS.submit(JSON.stringify(accepted)),
      }).record(EVENT.SESSION, operation),
    ),
  );
  assert.deepEqual(outcomes, [true, true]);
  for (const { owner, operation } of sessions) {
    assert.equal(
      await db
        .prepare(
          'SELECT owner FROM analytics_facts WHERE name=? AND operation=?',
        )
        .bind(EVENT.SESSION, operation)
        .first('owner'),
      owner,
    );
  }

  const analytics = await runtime.getBindings<Bindings>(name);
  const day = 86400000;
  for (const [kind, offset] of [
    [EVENT.EXTERNAL, day],
    [EVENT.CREDIT, 2 * day],
    [EVENT.CREDIT, 3 * day],
  ] as const) {
    const data = JSON.stringify({
      ...event,
      name: kind,
      time: time - 10 * day + offset,
      owner: owners[1],
      operation: crypto.randomUUID(),
    });
    assert.equal(await FACTS.submit(data), true);
    assert.equal(await FACTS.submit(data), true);
  }
  assert.equal(
    await FACTS.submit(
      JSON.stringify({
        ...event,
        time: time - 10 * day,
        owner: owners[1],
        operation: crypto.randomUUID(),
      }),
    ),
    true,
  );
  await checkClientReports(writers, db, origin);
  await refresh(analytics, time + 40 * day);
  await expire(analytics, time + 40 * day);
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_reads').first('n'),
    0,
  );
  const signupDay = Math.floor(time / day) * day - 10 * day;
  const summary = await db
    .prepare(
      'SELECT signups,activated,retained_d1,paid,repeated FROM analytics_cohorts WHERE signup_day=?',
    )
    .bind(signupDay)
    .first();
  assert.deepEqual(summary, {
    signups: 1,
    activated: 1,
    retained_d1: 1,
    paid: 1,
    repeated: 1,
  });
  assert.equal(
    await db.prepare('SELECT COUNT(*) AS n FROM analytics_facts').first('n'),
    0,
  );
});
