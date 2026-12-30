import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { gatewayTotals } from '@gyblos/gateway/operator';
import { ATTRIBUTION, matchFor } from '@gyblos/worker/attribution';

import { operator } from './support/analytics-admin';
import { config, day, market, monday } from './support/analytics-market';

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

void test('private grant matching pages invited and open members by their exact GitHub identities', async (t) => {
  const f = market(t);
  const at = monday - 10 * day;
  const count = ATTRIBUTION.page + 1;
  const ids = Array.from({ length: count }, (_, i) => String(i + 1));
  for (const id of ids) {
    const owner = f.member(Number(id), at);
    const name = Number(id) % 2 ? 'public-' + id : id;
    f.sql
      .prepare('UPDATE user SET name=?, email=? WHERE id=?')
      .run(name, 'github-' + name + '@accounts.invalid', owner);
  }
  let envelope = '';
  const report = await gatewayTotals(f.db, monday, 7, {
    ...config,
    ANALYTICS_ACCOUNTS: JSON.stringify(ids),
    GRANT_ATTRIBUTION_FROM: String(at),
    GRANT_ATTRIBUTION: {
      measure: async (request: string) => {
        envelope = request;
        return {
          subsidy: { accounts: count, activated: count, reported: count },
          exhaustion: null,
        };
      },
    },
  });
  assert.equal(report.welcome?.subsidy?.accounts, count);
  assert.doesNotMatch(envelope, /public-|github-|@accounts.invalid/);
  const body: unknown = JSON.parse(envelope);
  assert.ok(
    record(body) &&
      typeof body.nonce === 'string' &&
      Array.isArray(body.members),
  );
  const nonce = body.nonce;
  assert.deepEqual(
    body.members.map((row: unknown) => record(row) && row.match),
    await Promise.all(ids.sort().map((id) => matchFor(nonce, id))),
  );
});
