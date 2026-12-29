import assert from 'node:assert/strict';
import test from 'node:test';

import { gatewayTotals } from '@gyblos/gateway/operator';

import { operator } from './support/analytics-admin';
import {
  capture,
  config,
  day,
  hour,
  market,
  monday,
  seller,
  week,
} from './support/analytics-market';

void test('managed economics match captures and per-call approvals without adding deposits or cumulative channel authorizations', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 12; i++) {
    const owner = f.member(i, monday - 2 * week);
    capture(f, owner, monday - day, { alternate: i <= 10 });
  }
  const data = await f.report();
  const economics = data.economics;
  assert.ok(economics);
  assert.equal(economics.groups.length, 4);
  for (const row of economics.groups) {
    assert.equal(row.accounts, 12);
    assert.equal(row.calls, 12);
    assert.equal(row.revenue, 15000);
    assert.equal(row.approved, 12000);
    assert.equal(row.spread, 3000);
  }
  assert.deepEqual(economics.groups.map((row) => row.label).sort(), [
    'buyer-16',
    'managed/first',
    'provider-22',
    'seller-01',
  ]);
  assert.deepEqual(
    { ...economics.alternates },
    { calls: 10, accounts: 10, revenue: 12500, approved: 10000 },
  );
  const used = economics.occupancy[0];
  assert.equal(used?.busy, 12000);
  assert.equal(used?.slots, 2);
  assert.equal(used?.accounts, 12);
  assert.equal(economics.capital, null);
  assert.equal(economics.mismatch, false);
  assert.doesNotMatch(
    JSON.stringify(data),
    /hidden-vendor|private-batch|account-|a{64}/,
  );
  const view = await operator();
  const html = await (
    await view(
      '/',
      async () => ({
        through: monday,
        cohorts: [],
        events: [],
        active: null,
        loginClicks: null,
      }),
      async () => ({ ...data, asOf: monday }),
    )
  ).text();
  assert.match(html, /Authorized margin/);
  assert.match(html, /managed\/first/);
  assert.match(html, /\$0\.015/);
  assert.match(html, /No current channel snapshot/);
});
void test('a mismatched capture suppresses affected financial groups and compensating owner errors never restore a balance', async (t) => {
  const f = market(t);
  let last = '';
  for (let i = 1; i <= 10; i++)
    last = capture(f, f.member(i, monday - week), monday - day);
  assert.ok((await f.report()).money);
  f.sql.exec(
    "UPDATE credit_ledger SET available=available+1 WHERE owner='account-1' AND kind='capture';UPDATE credit_ledger SET available=available-1 WHERE owner='account-2' AND kind='capture'",
  );
  assert.equal((await f.report()).money, null);
  f.sql.prepare('UPDATE managed_calls SET cost=cost+1 WHERE id=?').run(last);
  const report = await f.report();
  assert.deepEqual(report.economics?.groups, []);
  assert.equal(report.economics?.mismatch, true);
  f.sql
    .prepare("UPDATE managed_calls SET cost=cost-1, approved='1.7' WHERE id=?")
    .run(last);
  assert.deepEqual((await f.report()).economics?.groups, []);
});
void test('rare sellers and fallback cohorts remain withheld, unknown labels cannot enter the report', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 12; i++) {
    const owner = f.member(i, monday - 2 * week);
    capture(f, owner, monday - day, {
      alternate: i <= 9,
      alias: i === 12 ? 'secret' : 'first',
      node: i <= 9 ? seller : 'b'.repeat(64),
    });
  }
  const economics = (await f.report()).economics;
  assert.deepEqual(
    economics?.groups.map((row) => row.label),
    ['managed/first'],
  );
  assert.deepEqual(economics?.occupancy, []);
  assert.equal(economics?.alternates, null);
  assert.doesNotMatch(JSON.stringify(economics), /secret|a{64}|b{64}/);
});
void test('channel capital needs a recent complete balance statement with unique channels and balanced atomic amounts', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 10; i++)
    capture(f, f.member(i, monday - week), monday - day);
  const item = {
    id: crypto.randomUUID(),
    seller: 'seller-01',
    deposit: 2000000,
    claimed: 100000,
    refunded: 0,
    open: true,
  };
  const closed = {
    ...item,
    id: crypto.randomUUID(),
    refunded: 1900000,
    open: false,
  };
  const input = {
    asOf: monday - 100,
    asset: 'USDC',
    complete: true,
    channels: [item, closed],
  };
  const read = async (statement: unknown) =>
    (
      await gatewayTotals(f.db, monday, 7, {
        ...config,
        CHANNEL_SNAPSHOT: JSON.stringify(statement),
      })
    ).economics?.capital;
  assert.deepEqual(await read(input), {
    asOf: input.asOf,
    locked: 1900000,
    open: 1,
  });
  for (const data of [
    { ...input, asOf: monday + 1 },
    { ...input, asOf: monday - hour - 1 },
    { ...input, complete: false },
    { ...input, channels: [item, item] },
    { ...input, channels: [{ ...item, claimed: 3000000 }] },
    { ...input, channels: [{ ...item, open: false }] },
  ])
    assert.equal(await read(data), null);
});

for (const fault of ['late hold', 'fractional amounts']) {
  void test(
    'reconciliation rejects per-row inconsistencies even when totals balance for ' +
      fault,
    async (t) => {
      const f = market(t);
      for (let i = 1; i <= 10; i++)
        capture(f, f.member(i, monday - week), monday - day, {
          amount: fault === 'fractional amounts' && i <= 2 ? 1250.5 : 1250,
        });
      if (fault === 'late hold') {
        f.sql.exec(
          "UPDATE credit_ledger SET created=created+2000 WHERE owner='account-1' AND kind='hold'",
        );
      }
      const data = await f.report();
      assert.equal(data.economics?.mismatch, true);
      assert.deepEqual(data.economics?.groups, []);
      assert.equal(data.money, null);
    },
  );
}
