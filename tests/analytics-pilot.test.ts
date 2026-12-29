import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import ts from 'typescript';

import { record } from '@gyblos/gateway/contract';
import { ACTION, EVENT, VERSION } from '@gyblos/sdk-analytics';

const origin = 'https://analytics.gyblos.com';
const issuer = 'https://synthetic.cloudflareaccess.com';
const site = 'https://console.example';
const date = '2026-10-01';
const gateway = 'gyblos-gateway';
const grants = 'gyblos-credits';
const analytics = 'gyblos-analytics';
function services() {
  const path = new URL(
    '../apps/analytics-admin/wrangler.jsonc',
    import.meta.url,
  );
  const data = ts.parseConfigFileTextToJson(
    path.pathname,
    readFileSync(path, 'utf8'),
  );
  assert.equal(data.error, undefined);
  const raw: unknown = data.config;
  assert.ok(record(raw) && record(raw.env) && record(raw.env.pilot));
  const pilot = raw.env.pilot;
  assert.equal(raw.workers_dev, false);
  assert.equal(raw.preview_urls, false);
  assert.deepEqual(raw.vars, { ADMIN_ENABLED: '0' });
  assert.deepEqual(pilot.vars, { ADMIN_ENABLED: '0', ADMIN_ORIGIN: origin });
  assert.deepEqual(pilot.routes, [
    { pattern: new URL(origin).hostname, custom_domain: true },
  ]);
  const services = {
    GATEWAY: { name: gateway, entrypoint: 'GatewayReports' },
    GRANTS: { name: grants, entrypoint: 'GrantReports' },
    REPORTS: { name: analytics, entrypoint: 'OperatorReports' },
  };
  const bindings = Object.entries(services).map(
    ([binding, { name, entrypoint }]) => ({
      binding,
      service: name,
      entrypoint,
    }),
  );
  assert.deepEqual(raw.services, bindings);
  assert.deepEqual(pilot.services, bindings);
  return services;
}
async function bundle(path: string) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../apps/' + path, import.meta.url))],
    bundle: true,
    write: false,
    external: ['cloudflare:*', 'node:*', ...builtinModules],
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    jsx: 'automatic',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const out = result.outputFiles[0];
  assert.ok(out);
  return out.text;
}
async function migrate(
  runtime: Miniflare,
  app: string,
  name: string,
  binding: string,
) {
  const db = await runtime.getD1Database(binding, name);
  const dir = new URL('../apps/' + app + '/migrations/', import.meta.url);
  for (const filename of readdirSync(dir)
    .filter((path) => path.endsWith('.sql'))
    .sort()) {
    for (const sql of readFileSync(new URL(filename, dir), 'utf8')
      .split(';')
      .filter((value) => value.trim()))
      await db.prepare(sql).run();
  }
  return db;
}
async function runtimeFor(publicKey: CryptoKey) {
  const jwk = await exportJWK(publicKey);
  const [admin, source, consoleScript, credit] = await Promise.all(
    [
      'analytics-admin/src/worker.ts',
      'analytics/src/worker.ts',
      'gateway/src/edge/entry.ts',
      'free-credits/src/entry.ts',
    ].map(bundle),
  );
  assert.ok(admin && source && consoleScript && credit);
  const blocked = async (): Promise<Response> =>
    assert.fail('No provider or network calls');
  const shared = {
    modules: true,
    compatibilityDate: date,
    compatibilityFlags: ['nodejs_compat'],
    outboundService: blocked,
  };
  const limiter = {
    namespace_id: '7',
    simple: { limit: 300, period: 60 },
  } as const;
  return new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      cf: false,
      workers: [
        {
          ...shared,
          name: 'admin',
          script: admin,
          bindings: {
            ADMIN_ENABLED: '1',
            ADMIN_ORIGIN: origin,
            ACCESS_ISSUER: issuer,
            ACCESS_AUDIENCE: 'local',
            ADMIN_READERS: '{"operator":"reader-42"}',
          },
          serviceBindings: services(),
          outboundService: async (request) => {
            assert.equal(request.url, issuer + '/cdn-cgi/access/certs');
            return Response.json({ keys: [jwk] });
          },
        },
        {
          ...shared,
          name: analytics,
          script: source,
          d1Databases: ['ANALYTICS_DB'],
          bindings: {
            ANALYTICS_ORIGIN: site,
            ANALYTICS_ENABLED: '1',
            REPORTS_ENABLED: '1',
          },
          ratelimits: { ANALYTICS_LIMITER: limiter },
        },
        {
          ...shared,
          name: gateway,
          routes: ['console.example/*'],
          script: consoleScript,
          queueProducers: { ANALYTICS_QUEUE: 'local-drain' },
          queueConsumers: {
            'local-drain': { maxBatchSize: 1, maxBatchTimeout: 0 },
          },
          d1Databases: ['DB'],
          bindings: {
            ORIGIN: site,
            API_ORIGIN: site,
            STRIPE_ENABLED: '0',
            CREDITS_ENABLED: '0',
            PRODUCT_ANALYTICS: '1',
            ANALYTICS_ACCOUNTS: JSON.stringify(
              Array.from({ length: 10 }, (_, i) => String(i + 1)),
            ),
            GRANT_ATTRIBUTION_FROM: String(Date.now() - 50 * 86400000),
            REPORTS_ENABLED: '1',
          },
          ratelimits: { ANALYTICS_LIMITER: { ...limiter, namespace_id: '12' } },
          serviceBindings: {
            ANALYTICS_EVENTS: { name: analytics, entrypoint: 'BrowserEvents' },
            ANALYTICS_FACTS: { name: analytics, entrypoint: 'ServerFacts' },
            GRANT_ATTRIBUTION: { name: grants, entrypoint: 'GrantAttribution' },
          },
        },
        {
          ...shared,
          name: grants,
          script: credit,
          d1Databases: ['CREDITS_DB'],
          bindings: { REPORTS_ENABLED: '1', GRANT_ATTRIBUTION_ENABLED: '1' },
        },
      ],
    }),
  );
}

function assertion(privateKey: Parameters<SignJWT['sign']>[0]) {
  return new SignJWT({ type: 'app' })
    .setSubject('operator')
    .setIssuer(issuer)
    .setAudience('local')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'RS256' })
    .sign(privateKey);
}
async function history(runtime: Miniflare) {
  const gatewayDb = await runtime.getD1Database('DB', gateway);
  const free = await runtime.getD1Database('CREDITS_DB', grants);
  const now = Date.now();
  const signup = now - 44 * 86400000;
  for (let i = 0; i < 10; i++) {
    const id = 'isolated-' + i;
    await gatewayDb
      .prepare('INSERT INTO user VALUES(?,?,?,1,NULL,?,?)')
      .bind(
        id,
        String(i + 1),
        'github-' + (i + 1) + '@accounts.invalid',
        signup,
        signup,
      )
      .run();
    await gatewayDb
      .prepare('INSERT INTO product_members VALUES(?,?,?)')
      .bind(id, crypto.randomUUID(), signup)
      .run();
    await gatewayDb
      .prepare('INSERT INTO product_paths VALUES(?,?,NULL,NULL)')
      .bind(id, signup + 10)
      .run();
    await gatewayDb
      .prepare(
        "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) VALUES(?,?,'api','openai','private','ok',?,5)",
      )
      .bind(id, id, now - 86400000)
      .run();
    await free
      .prepare(
        'INSERT INTO credit_grants(id,buyer,budget_usd_micros,remaining_usd_micros,expires_at,created_at) VALUES(?,?,5000000,0,?,?)',
      )
      .bind(id, id, now + 86400000, signup + 1)
      .run();
    await free
      .prepare("INSERT INTO credit_claims VALUES(?,?,'fixture',?)")
      .bind(i + 1, id, signup + 1)
      .run();
    await free
      .prepare(
        "INSERT INTO credit_reservations(id,grant_id,seller,model_id,input_usd_micros_per_million,output_usd_micros_per_million,reserved_usd_micros,actual_usd_micros,state,created_at,updated_at) VALUES(?,?,'private','private',1,1,5000000,5000000,'reported',?,?)",
      )
      .bind(id, id, signup + 2, signup + 3)
      .run();
  }
}
void test('private pilot runs four product Workers over isolated local D1 stores, closed routes and audited reads', async (t) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const runtime = await runtimeFor(publicKey);
  t.after(() => runtime.dispose());
  const db = await migrate(runtime, 'analytics', analytics, 'ANALYTICS_DB');
  await migrate(runtime, 'gateway', gateway, 'DB');
  await migrate(runtime, 'free-credits', grants, 'CREDITS_DB');
  const worker = await runtime.getWorker(gateway);
  const headers = {
    origin: site,
    'content-type': 'application/json',
    'x-gyblos-console': '1',
  };
  const url = site + '/api/console/analytics/';
  const consent = await runtime.dispatchFetch(url + 'consent', {
    method: 'POST',
    headers,
    body: '{"enabled":true}',
  });
  assert.equal(consent.status, 200);
  const choice: unknown = await consent.json();
  assert.ok(record(choice) && typeof choice.revision === 'string');
  const cookie = consent.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const body = JSON.stringify([
    {
      version: VERSION,
      id: crypto.randomUUID(),
      time: Date.now(),
      name: EVENT.ACTION,
      properties: { surface: ACTION.VISIT },
    },
  ]);
  assert.equal(
    (
      await runtime.dispatchFetch(url + 'events', {
        method: 'POST',
        headers: {
          ...headers,
          cookie,
          'x-gyblos-consent-revision': choice.revision,
        },
        body,
      })
    ).status,
    200,
  );
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_intents').first('n'),
    1,
  );
  await history(runtime);
  const sign = await assertion(privateKey);
  assert.equal((await runtime.dispatchFetch(origin)).status, 404);
  const result = await runtime.dispatchFetch(
    origin + '/?days=14&provider=openai',
    { headers: { 'Cf-Access-Jwt-Assertion': sign } },
  );
  assert.equal(result.status, 200);
  const html = await result.text();
  assert.match(html, /14 complete/);
  assert.match(html, /Data Health/);
  assert.match(html, /Delivery unverified/);
  assert.match(html, /Welcome subsidy per activated account/);
  assert.match(html, /After welcome credit runs out/);
  assert.match(html, /Waiting for two complete weeks/);
  assert.match(html, /Activation and friction/);
  assert.match(html, />openai<\/td>/);
  assert.match(html, /\$50\.00/);
  assert.doesNotMatch(html, /isolated-|reader-42|>private</);
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_reads').first('n'),
    1,
  );
  assert.equal(
    (
      await runtime.dispatchFetch(url + 'consent', {
        method: 'POST',
        headers: { ...headers, cookie },
        body: JSON.stringify({ enabled: false, revision: choice.revision }),
      })
    ).status,
    200,
  );
  await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: new Date() });
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_intents').first('n'),
    0,
  );
});

void test('scheduled workerd services prepare both D1 reports and serve matched health through audited operator RPC', async (t) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const runtime = await runtimeFor(publicKey);
  t.after(() => runtime.dispose());
  const db = await migrate(runtime, 'analytics', analytics, 'ANALYTICS_DB');
  const source = await migrate(runtime, 'gateway', gateway, 'DB');
  await migrate(runtime, 'free-credits', grants, 'CREDITS_DB');
  await history(runtime);
  const past = Date.now() - 2 * 86400000;
  const series =
    'WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<50000) ';
  await source
    .prepare(
      series +
        "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'history-'||n,'isolated-0','api','openai','private','error',?,5 FROM rows",
    )
    .bind(past)
    .run();
  await db
    .prepare(
      series +
        "INSERT INTO analytics_facts(name,owner,operation,version,occurred,received) SELECT ?,?,printf('00000000-0000-4000-8000-%012d',n),1,?,? FROM rows",
    )
    .bind(EVENT.SESSION, crypto.randomUUID(), past, past)
    .run();
  for (const workerName of [gateway, analytics]) {
    const worker = await runtime.getWorker(workerName);
    await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: new Date() });
  }
  for (const store of [source, db])
    assert.equal(
      await store
        .prepare(
          'SELECT count(*) n FROM prepared_reports WHERE checked IS NOT NULL',
        )
        .first('n'),
      2,
    );
  const sign = await assertion(privateKey);
  for (const days of [7, 14]) {
    const sent = await source
      .prepare(
        "SELECT json_extract(payload,'$.health.volume.total') n,json_extract(payload,'$.health.volume.fingerprint') digest,json_extract(payload,'$.health.scanned') scanned FROM prepared_reports WHERE days=?",
      )
      .bind(days)
      .first();
    const saved = await db
      .prepare(
        "SELECT json_extract(payload,'$.delivery.total') n,json_extract(payload,'$.delivery.fingerprint') digest FROM prepared_reports WHERE days=?",
      )
      .bind(days)
      .first();
    assert.equal(sent?.n, 10, 'accepted Gateway activity');
    assert.ok(sent?.scanned);
    assert.equal(saved?.n, 10, 'delivered activity');
    assert.ok(
      typeof sent?.digest === 'string' && sent.digest === saved?.digest,
      'summaries agree',
    );
    const result = await runtime.dispatchFetch(origin + '/?days=' + days, {
      headers: { 'Cf-Access-Jwt-Assertion': sign },
    });
    assert.equal(result.status, 200);
    const html = await result.text();
    assert.equal(
      html.match(
        /Delivery (?:unverified|mismatch|pending|matched)|Scanner overdue|Source history gap/,
      )?.[0],
      'Delivery matched',
    );
    assert.match(html, /Prepared at/);
    assert.match(html, /Settlement unverified/);
    assert.doesNotMatch(html, /isolated-|fingerprint|history-1|reader-42/);
  }
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_reads').first('n'),
    2,
  );
});

void test('workerd drains a real local queue over D1 and the private RPC with a single scheduled invocation', async (t) => {
  const { publicKey } = await generateKeyPair('RS256');
  const runtime = await runtimeFor(publicKey);
  t.after(() => runtime.dispose());
  const db = await migrate(runtime, 'analytics', analytics, 'ANALYTICS_DB');
  const source = await migrate(runtime, 'gateway', gateway, 'DB');
  await migrate(runtime, 'free-credits', grants, 'CREDITS_DB');
  await history(runtime);
  await source
    .prepare(
      "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<1400) INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'queued-'||i,owner,key_id,provider,model,status,started,latency FROM requests CROSS JOIN ids WHERE id='isolated-0'",
    )
    .run();
  const worker = await runtime.getWorker(gateway);
  await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: new Date() });
  const count = () =>
    source
      .prepare(
        'SELECT count(*) n FROM product_deliveries WHERE sent IS NOT NULL',
      )
      .first('n');
  const until = Date.now() + 15000;
  while ((await count()) !== 1410 && Date.now() < until) await pause(100);
  assert.equal(await count(), 1410);
  assert.equal(
    await db
      .prepare('SELECT count(*) n FROM analytics_facts WHERE name=?')
      .bind(EVENT.EXTERNAL)
      .first('n'),
    1410,
  );
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_activity').first('n'),
    10,
  );
});
