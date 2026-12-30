import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { grantConversion } from '@gyblos/free-credits/operator';
import { record } from '@gyblos/gateway/contract';
import { gatewayTotals } from '@gyblos/gateway/operator';

import { operator } from './support/analytics-admin';
import { config, day, market, monday } from './support/analytics-market';
import { createSqliteCreditsD1 } from './support/free-credits-d1';

void test('network funding reconciles to provider calls and suppresses the full breakdown for any smaller cohort', async (t) => {
  const f = market(t);
  const at = monday - day;
  const owners = Array.from({ length: 10 }, (_, i) => f.member(i + 1, at));
  const first = owners[0];
  assert.ok(first);
  const request = (owner: string, funding: string | null, play = false) => {
    const id = f.request(owner, at, { provider: 'gyblos', play });
    f.sql.prepare('UPDATE requests SET funding=? WHERE id=?').run(funding, id);
  };
  for (const owner of owners) {
    request(owner, 'free');
    request(owner, 'welcome', true);
  }
  const route = async () => {
    const { routes } = await f.report();
    assert.equal(routes.length, 1);
    const row = routes[0];
    assert.ok(row);
    assert.equal(row.accounts, 10);
    return row;
  };
  assert.deepEqual((await route()).funding, {
    free: 10,
    welcome: 0,
    unknown: 0,
  });
  for (const owner of owners.slice(1)) request(owner, 'welcome');
  assert.equal((await route()).requests, 19);
  assert.ok(!('funding' in (await route())));
  request(first, 'welcome');
  assert.deepEqual((await route()).funding, {
    free: 10,
    welcome: 10,
    unknown: 0,
  });
  for (const owner of owners.slice(1)) request(owner, null);
  assert.ok(!('funding' in (await route())));
  request(first, null);
  const complete = await f.report();
  const row = complete.routes[0];
  assert.equal(row?.requests, 30);
  assert.deepEqual(row?.funding, { free: 10, welcome: 10, unknown: 10 });
  const ui = await operator();
  const html = async (routes: unknown) =>
    (
      await ui(
        '/',
        async () => ({
          through: monday,
          cohorts: [],
          events: [],
          active: null,
          loginClicks: null,
        }),
        async () => ({ ...complete, asOf: monday, routes }),
      )
    ).text();
  const rendered = await html(complete.routes);
  assert.match(rendered, /Free[^<]*10/);
  assert.match(rendered, /Welcome[^<]*10/);
  assert.match(rendered, /Unknown[^<]*10/);
  for (const funding of [
    { free: 10, welcome: 12, unknown: 8 },
    { free: 10, welcome: 10, unknown: 0 },
  ]) {
    const invalid = await html([{ ...row, funding }]);
    assert.doesNotMatch(invalid, /Free[^<]*10/);
  }
});

void test('repeated network calls from one owner cannot satisfy the report threshold', async (t) => {
  const f = market(t);
  const at = monday - day;
  const update = f.sql.prepare('UPDATE requests SET funding=? WHERE id=?');
  for (let i = 1; i <= 10; i++) {
    const owner = f.member(i, at);
    update.run('free', f.request(owner, at, { provider: 'gyblos' }));
    if (i === 1)
      for (let j = 0; j < 10; j++)
        update.run('welcome', f.request(owner, at, { provider: 'gyblos' }));
  }
  const [route] = (await f.report()).routes;
  assert.equal(route?.requests, 20);
  assert.ok(route && !('funding' in route));
});

function privateGrants(t: TestContext, count: number, duplicate?: number) {
  const f = market(t);
  const free = createSqliteCreditsD1();
  t.after(() => free.raw.close());
  const at = monday - 10 * day;
  const ids: string[] = [];
  const signups: number[] = [];
  const calls: string[] = [];
  function workspace(index: number, name: string) {
    const owner = f.member(index, at + index);
    f.sql
      .prepare('UPDATE user SET name=?, email=? WHERE id=?')
      .run(name, 'github-' + name + '@accounts.invalid', owner);
    f.sql
      .prepare('INSERT INTO product_paths VALUES(?,?,NULL,NULL)')
      .run(owner, at + day);
  }
  for (let i = 1; i <= count; i++) {
    const id = String(1000 + i);
    ids.push(id);
    workspace(i, i % 2 ? 'public-' + id : id);
    if (duplicate === i) workspace(count + 1, i % 2 ? id : 'public-' + id);
    else signups.push(at + i);
    const grant = 'grant-' + id;
    free.raw
      .prepare(
        "INSERT INTO credit_grants(id,buyer,budget_usd_micros,remaining_usd_micros,expires_at,created_at) VALUES(?,'sample',100,100,?,?)",
      )
      .run(grant, monday, at + day);
    free.raw
      .prepare("INSERT INTO credit_claims VALUES(?,?,'sample',?)")
      .run(Number(id), grant, at + day);
  }
  const read = () =>
    gatewayTotals(f.db, monday, 7, {
      ...config,
      ANALYTICS_ACCOUNTS: JSON.stringify(ids),
      GRANT_ATTRIBUTION_FROM: String(at),
      GRANT_ATTRIBUTION: {
        measure: async (request: string) => {
          calls.push(request);
          return grantConversion(free, request, monday);
        },
      },
    });
  return { f, read, signups, calls };
}

for (const { name, count, duplicate } of [
  {
    name: 'pages invited and open members by their exact GitHub identities',
    count: 257,
    duplicate: undefined,
  },
  {
    name: 'omits both histories of an ambiguous identity inside a page',
    count: 11,
    duplicate: 3,
  },
  {
    name: 'excludes an ambiguity across the 256th and 257th rows before paging',
    count: 258,
    duplicate: 256,
  },
]) {
  void test('private grant matching ' + name, async (t) => {
    const { f, read, signups, calls } = privateGrants(t, count, duplicate);
    const report = await read();
    assert.deepEqual(report.welcome?.subsidy, {
      accounts: signups.length,
      activated: signups.length,
      reported: 0,
    });
    assert.equal(calls.length, 1);
    const envelope = calls[0];
    assert.ok(envelope);
    assert.doesNotMatch(envelope, /public-|github-|@accounts.invalid/);
    const body: unknown = JSON.parse(envelope);
    assert.ok(record(body) && Array.isArray(body.members));
    assert.deepEqual(
      body.members.map((row: unknown) => record(row) && row.signup),
      signups,
    );
    assert.equal(
      f.sql.prepare('SELECT count(*) n FROM product_paths').get()?.n,
      count + Number(!!duplicate),
    );
  });
}

void test('nine unambiguous grant identities and one duplicate never reach the private credit service', async (t) => {
  const { read, calls } = privateGrants(t, 10, 2);
  assert.equal((await read()).welcome, null);
  assert.equal(calls.length, 0);
});
