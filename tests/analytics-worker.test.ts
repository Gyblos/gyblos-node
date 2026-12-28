import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

import {
  createBrowser,
  createServer,
  EVENT,
  VERSION,
} from '@gyblos/sdk-analytics';

interface Writers {
  CLICKS: {
    submit(body: string, origin: string, consent: boolean): Promise<boolean>;
  };
  FACTS: { submit(body: string): Promise<boolean> };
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
          bindings: { ANALYTICS_ENABLED: '1', ANALYTICS_ORIGIN: origin },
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
  const { CLICKS, FACTS } = await runtime.getBindings<Writers>('host');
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
});
