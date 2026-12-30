import assert from 'node:assert/strict';
import { test } from 'node:test';

import { operator } from './support/analytics-admin';
import { day, market, monday } from './support/analytics-market';

void test('network funding reconciles to provider calls and suppresses the full breakdown for any smaller cohort', async (t) => {
  const f = market(t);
  const at = monday - day;
  const owners = Array.from({ length: 10 }, (_, i) => f.member(i + 1, at));
  const first = owners[0];
  assert.ok(first);
  const record = (owner: string, funding: string | null, play = false) => {
    const id = f.request(owner, at, { provider: 'gyblos', play });
    f.sql.prepare('UPDATE requests SET funding=? WHERE id=?').run(funding, id);
  };
  for (const owner of owners) {
    record(owner, 'free');
    record(owner, 'welcome', true);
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
  for (const owner of owners.slice(1)) record(owner, 'welcome');
  assert.equal((await route()).requests, 19);
  assert.ok(!('funding' in (await route())));
  record(first, 'welcome');
  assert.deepEqual((await route()).funding, {
    free: 10,
    welcome: 10,
    unknown: 0,
  });
  for (const owner of owners.slice(1)) record(owner, null);
  assert.ok(!('funding' in (await route())));
  record(first, null);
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
