import assert from 'node:assert/strict';
import test from 'node:test';

import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createAdmin } from '@gyblos/analytics-admin/worker';
import { readDashboard } from '@gyblos/analytics/app';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const day = 86400000;
const now = Math.floor(Date.now() / day) * day;
void test('operator report audits access, excludes small groups and returns only aggregate counts', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    REPORTS_ENABLED: '1',
  };
  const read = () => readDashboard(env, 'reader-01', now);
  assert.equal(
    await readDashboard({ ...env, REPORTS_ENABLED: '0' }, 'reader-01', now),
    null,
  );
  const insert = db.raw.prepare(
    'INSERT INTO analytics_cohorts VALUES(?,1,?,?,0,?,?,?,?,0,0,2,?,2,?,2,?)',
  );
  for (const n of [10, 3])
    insert.run(
      now - (n + 35) * day,
      now,
      n,
      n === 10 ? 6 : 2,
      n,
      n === 10 ? 3 : 1,
      n,
      n,
      n,
      n,
    );
  const result = await read();
  assert.ok(result);
  assert.equal(result.cohorts.length, 1);
  assert.equal(result.cohorts[0]?.activated, 6);
  assert.equal(result.cohorts[0]?.paid, 3);
  assert.ok(!JSON.stringify(result).includes('reader-01'));
  assert.equal(
    db.raw.prepare('SELECT COUNT(*) n FROM analytics_reads').get()?.n,
    1,
  );
  db.raw.exec('DROP TABLE analytics_reads');
  await assert.rejects(read);
});

void test('operator pages verify Access issuer, audience, expiration and role before any service read', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const app = createAdmin(() => keys);
  const issuer = 'https://example.cloudflareaccess.com';
  const origin = 'https://reports.example';
  const audience = 'private-pilot';
  const sign = (
    subject = 'operator',
    aud = audience,
    iss = issuer,
    exp = '5m',
  ) =>
    new SignJWT({ type: 'app' })
      .setSubject(subject)
      .setIssuer(iss)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(exp)
      .setProtectedHeader({ alg: 'RS256' })
      .sign(privateKey);
  let reads = 0;
  const env = {
    ADMIN_ENABLED: '1',
    ADMIN_ORIGIN: origin,
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: audience,
    ADMIN_READERS: JSON.stringify({ operator: 'reader-01' }),
    REPORTS: {
      async read(role: string) {
        assert.equal(role, 'reader-01');
        reads++;
        return {
          through: Math.floor(Date.now() / day) * day,
          cohorts: [],
          active: null,
          events: [],
          loginClicks: null,
        };
      },
    },
  };
  const request = (token = '', path = '/') =>
    new Request(origin + path, {
      headers: { 'Cf-Access-Jwt-Assertion': token },
    });
  const token = await sign();
  for (const invalid of [
    '',
    await sign('member'),
    await sign('operator', 'other'),
    await sign('operator', audience, 'https://other.cloudflareaccess.com'),
    await sign('operator', audience, issuer, '0s'),
  ]) {
    assert.equal((await app.fetch(request(invalid), env)).status, 404);
  }
  assert.equal(
    (await app.fetch(request(token, '/?owner=other'), env)).status,
    404,
  );
  assert.equal(
    (await app.fetch(request(token), { ...env, ADMIN_ENABLED: '0' })).status,
    404,
  );
  assert.equal(reads, 0);
  const response = await app.fetch(request(token), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.match(await response.text(), /No reportable cohorts/);
  assert.equal(reads, 1);
  for (const read of [
    async () => null,
    async () => ({ secret: 'canary' }),
    async () => {
      throw Error('canary');
    },
  ]) {
    const outage = await app.fetch(request(token), {
      ...env,
      REPORTS: { read },
    });
    assert.equal(outage.status, 503);
    assert.doesNotMatch(await outage.text(), /canary/);
  }
});

void test('daily cohorts and core users reconcile with two days of activity and stale and invalid sources are distinct', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    REPORTS_ENABLED: '1',
  };
  for (let owner = 0; owner < 10; owner++) {
    for (const timestamp of [now - day, now - day * 2, now]) {
      db.raw
        .prepare('INSERT INTO analytics_activity VALUES(?,?,?,?)')
        .run('owner-' + owner, timestamp, timestamp, timestamp);
      db.raw
        .prepare(
          "INSERT INTO analytics_facts(version,name,occurred,received,operation,owner) VALUES(1,'external_inference_completed',?,?,?,?)",
        )
        .run(
          timestamp,
          timestamp,
          'op-' + timestamp + '-' + owner,
          'owner-' + owner,
        );
    }
  }
  db.raw
    .prepare(
      'INSERT INTO analytics_cohorts VALUES(?,1,?,10,0,6,10,3,10,2,3,4,10,3,10,2,10)',
    )
    .run(now - day * 45, now - day);
  const report = await readDashboard(env, 'reader-01', now);
  assert.deepEqual(
    { ...report?.active },
    { daily: 10, weekly: 10, monthly: 10, core: 10 },
  );
  assert.deepEqual(report?.events, [
    { stage: 'external', attempts: 20, people: 10 },
  ]);
  assert.equal(report?.cohorts[0]?.repeated, null);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const issuer = 'https://example.cloudflareaccess.com';
  const origin = 'https://reports.example';
  const token = await new SignJWT({ type: 'app' })
    .setSubject('operator')
    .setIssuer(issuer)
    .setAudience('pilot')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'RS256' })
    .sign(privateKey);
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const app = createAdmin(() => keys);
  const fetchPage = async (credited: number) =>
    app.fetch(
      new Request(origin, { headers: { 'Cf-Access-Jwt-Assertion': token } }),
      {
        ADMIN_ENABLED: '1',
        ACCESS_ISSUER: issuer,
        ADMIN_ORIGIN: origin,
        ACCESS_AUDIENCE: 'pilot',
        ADMIN_READERS: '{"operator":"reader-01"}',
        REPORTS: { read: async () => report },
        GATEWAY: {
          read: async () => ({
            asOf: 1,
            money: {
              available: 8250000,
              held: 500000,
              consumed: 1250000,
              credited,
              orders: 10,
              payers: 10,
            },
            keys: null,
            routes: [],
          }),
        },
        GRANTS: {
          read: async () => {
            throw Error('private-canary');
          },
        },
      },
    );
  const page = await (await fetchPage(10000000)).text();
  for (const value of [
    '60.0%',
    '30.0%',
    'Stale balance',
    'Grant totals unavailable',
    '$8.25',
    'Stale ·',
    'tabindex="0"',
  ])
    assert.ok(page.includes(value), value);
  assert.doesNotMatch(page, /private-canary|owner-/);
  const invalid = await (await fetchPage(123)).text();
  assert.match(invalid, /Ledger totals unavailable/);
});
