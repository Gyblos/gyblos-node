import assert from 'node:assert/strict';
import test from 'node:test';

import { operator } from './support/analytics-admin';
import { day, hour, market, monday, week } from './support/analytics-market';

void test('signup cohorts separate first success, first error, Playground and unsuccessful or unused committed keys', async (t) => {
  const f = market(t);
  const start = monday - week - day;
  for (let i = 0; i < 12; i++) {
    const id = f.member(i + 1, start);
    f.key(id, start + 1);
    f.request(id, start + 100, { play: true, latency: 100 });
    if (i < 11)
      f.request(id, start + 200, { status: 'error', code: 503, latency: 25 });
    if (i < 10) {
      f.request(id, start + 1000, { latency: 100 + i, ttft: 100 });
      f.request(id, start + day + 1, { latency: 200 });
    }
  }
  const late = f.member(20, start, start + 500);
  f.request(late, start + 700);
  f.member(21, monday - 1);
  const data = await f.report();
  assert.deepEqual(
    { ...data.friction?.acquisition },
    {
      accounts: 12,
      keys: 12,
      activated: 10,
      afterKey: 10,
      returned: 10,
      errorsBefore: 11,
      unactivated: 2,
    },
  );
  const metrics = data.friction?.first;
  assert.deepEqual(
    { ...metrics?.find((row) => row.kind === 'external') },
    { kind: 'external', accounts: 10, p50: 1104, p95: 1109 },
  );
  assert.equal(metrics?.find((row) => row.kind === 'playground')?.p50, 200);
  assert.equal(metrics?.find((row) => row.kind === 'error')?.p95, 225);
  assert.deepEqual(
    { ...data.friction?.keys },
    {
      issued: 12,
      accounts: 12,
      attempted: 11,
      successful: 10,
      successfulOwners: 10,
      unused: 1,
      unsuccessful: 2,
    },
  );
  assert.doesNotMatch(JSON.stringify(data), /account-|synthetic-tail-canary/);
  const page = await operator();
  const response = await page(
    '/',
    async () => ({
      through: monday,
      cohorts: [],
      active: null,
      events: [],
      loginClicks: null,
    }),
    async () => ({ ...data, asOf: monday }),
  );
  const html = await response.text();
  assert.match(html, /Time to first success/);
  assert.match(html, /data-heading="p95"/);
  assert.match(html, /1,104 ms/);
  assert.match(html, /11 of 12/);
  assert.match(html, /Owners without a successful new key/);
  assert.match(html, /2 of 12/);
  assert.doesNotMatch(html, /account-|synthetic-tail-canary/);
});
void test('model return and latency bands compare only mature successful external attempts with observed streaming timings', async (t) => {
  const f = market(t);
  for (let i = 0; i < 12; i++) {
    const id = f.member(i + 1, monday - week * 2);
    f.request(id, monday - week + hour, { ttft: 100 });
    if (i < 8) f.request(id, monday - 5 * day, { ttft: 100 });
    if (i < 4)
      f.request(id, monday - week + 2 * hour, { ttft: 5000, latency: 5500 });
    f.request(id, monday - week + 3 * hour, {
      model: 'unapproved-sensitive-model',
    });
    f.request(id, monday - 1, { play: true, ttft: 5 });
  }
  const data = await f.report();
  assert.deepEqual(
    data.friction?.models.map((row) => ({ ...row })),
    [{ model: 'openai/mini', accounts: 12, returned: 8 }],
  );
  assert.deepEqual(
    data.friction?.bands.map((row) => ({ ...row })),
    [{ band: 'fast', accounts: 12, returned: 8 }],
  );
  assert.doesNotMatch(JSON.stringify(data), /unapproved|sensitive-model/);
});
void test('only an opted-in population can surface a group and the seven-day key window must fully mature', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 10; i++) {
    const at = i === 10 ? monday - 1 : monday - 2 * week;
    const id = f.member(i, at);
    f.key(id, at);
    f.request(id, at);
  }
  const data = await f.report();
  assert.equal(data.friction?.acquisition, null);
  assert.equal(data.friction?.keys, null);
  assert.deepEqual(data.friction?.first, []);
  assert.deepEqual(data.friction?.bands, []);
});

void test('conversion requires BYOK first, a full thirty days of follow-up and an independent paid signal', async (t) => {
  const f = market(t);
  const first = monday - 34 * day;
  const add = f.sql.prepare('INSERT INTO product_paths VALUES(?,?,?,?)');
  for (let i = 1; i <= 12; i++) {
    const id = f.member(i, first - day);
    add.run(
      id,
      first,
      i <= 7 ? first + day : i === 8 ? first + 30 * day : null,
      i <= 3 ? first + 2 * day : null,
    );
  }
  add.run(f.member(13, first - day), first, first - 1, null);
  add.run(f.member(14, first - day), monday - 25 * day, null, null);
  const data = await f.report();
  assert.deepEqual(
    { ...data.friction?.switching },
    { eligible: 12, network: 7, paid: 3 },
  );
});
void test('nonadmitted model demand uses a public allowlist, ten owners and separate capacity failures', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 12; i++) {
    const id = f.member(i, monday - week * 2);
    const at = monday - day;
    f.sql
      .prepare('INSERT INTO product_refusals VALUES(?,?,?,?,?,?)')
      .run(id, at, 404, 'managed/absent', at, 3);
    if (i <= 9)
      f.sql
        .prepare('INSERT INTO product_refusals VALUES(?,?,?,?,?,?)')
        .run(id, at, 404, 'managed/first', at, 5);
    f.request(id, at, {
      status: 'error',
      code: 429,
      model: 'first',
      provider: 'managed',
    });
    f.request(id, at, {
      status: 'error',
      code: 402,
      model: 'first',
      provider: 'managed',
    });
  }
  const data = await f.report();
  assert.deepEqual(
    data.friction?.demand.map((row) => ({ ...row })),
    [{ model: 'managed/absent', accounts: 12, attempts: 36 }],
  );
  assert.deepEqual(
    data.friction?.capacity.map((row) => ({ ...row })),
    [{ model: 'managed/first', accounts: 12, attempts: 12 }],
  );
});
void test('network share separates calls and known tokens, suppresses small segments and counts owners once', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 30; i++) {
    const owner = f.member(i, monday - 2 * week);
    if (i <= 20) f.request(owner, monday - day, { tokens: 15 });
    if (i >= 11)
      f.request(owner, monday - day, { provider: 'gyblos', tokens: 45 });
    f.request(owner, monday - day, { play: true });
    f.request(owner, monday - day, { provider: 'gyblos', status: 'cancelled' });
  }
  const data = await f.report();
  assert.deepEqual(
    { ...data.friction?.mix },
    {
      accounts: 30,
      byok: 10,
      shared: 10,
      network: 10,
      calls: 40,
      gyblos: 20,
      known: 40,
      tokens: 2400,
      networkTokens: 1800,
    },
  );
  f.sql.exec(
    "UPDATE requests SET output=NULL WHERE owner='account-12' AND provider='gyblos';DELETE FROM product_members WHERE owner='account-5'",
  );
  assert.deepEqual(
    { ...(await f.report()).friction?.mix },
    {
      accounts: 29,
      byok: null,
      shared: null,
      network: null,
      calls: 39,
      gyblos: 20,
      known: 38,
      tokens: 2280,
      networkTokens: 1710,
    },
  );
  f.sql.exec('UPDATE requests SET output=NULL');
  const missing = (await f.report()).friction?.mix;
  assert.equal(missing?.known, 0);
  assert.equal(missing?.tokens, null);
  assert.equal(missing?.networkTokens, null);
});
void test('one person with two keys still counts once when only one key succeeds', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 10; i++) {
    const owner = f.member(i, monday - week * 2);
    f.key(owner, monday - week * 2);
    f.request(owner, monday - week * 2 + day);
  }
  f.sql
    .prepare(
      "INSERT INTO apikey(id,config_id,reference_id,key,created_at,updated_at,enabled) VALUES('second','sample','account-1','unused',?,?,1)",
    )
    .run(monday - week * 2, monday - week * 2);
  f.sql.exec(
    "INSERT INTO key_policy(id,daily,external,tail) VALUES('second',10,1,'tail')",
  );
  const keys = (await f.report()).friction?.keys;
  assert.equal(keys?.issued, 11);
  assert.equal(keys?.accounts, 10);
  assert.equal(keys?.successfulOwners, 10);
  assert.equal(keys?.unsuccessful, 1);
});
void test('one cohort scan supplies both activation and first-outcome timings even with no eligible timing samples', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 10; i++) f.member(i, monday - 10 * day);
  const prepare = t.mock.method(f.db, 'prepare');
  const report = await f.report();
  assert.equal(report.friction?.acquisition?.unactivated, 10);
  assert.deepEqual(report.friction?.first, []);
  const reads = prepare.mock.calls.filter((item) =>
    item.arguments[0].includes('product_refusals f WHERE'),
  );
  assert.equal(reads.length, 1);
});

void test('refused managed requests count as attempts and leave keys unused until an admission', async (t) => {
  const f = market(t);
  const at = monday - week - day;
  for (let i = 1; i <= 10; i++) {
    const owner = f.member(i, at);
    f.key(owner, at);
    f.request(owner, at + 1, {
      provider: 'managed',
      status: 'error',
      code: 402,
    });
  }
  const data = await f.report();
  assert.deepEqual(
    { ...data.friction?.keys },
    {
      accounts: 10,
      issued: 10,
      attempted: 10,
      unused: 10,
      successful: 0,
      successfulOwners: 0,
      unsuccessful: 10,
    },
  );
  const page = await operator();
  const response = await page(
    '/',
    async () => ({
      through: monday,
      cohorts: [],
      active: null,
      events: [],
      loginClicks: null,
    }),
    async () => ({ ...data, asOf: monday }),
  );
  assert.equal(response.status, 200);
  assert.match(await response.text(), /10 unused/);
  f.request('account-1', at + 2, { status: 'error', code: 503 });
  assert.equal((await f.report()).friction?.keys?.unused, 9);
});
