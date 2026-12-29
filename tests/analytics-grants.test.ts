import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { grantConversion, grantTotals } from '@gyblos/free-credits/operator';
import { gatewayTotals } from '@gyblos/gateway/operator';

import { operator } from './support/analytics-admin';
import { config, day, market, monday } from './support/analytics-market';
import { createSqliteCreditsD1 } from './support/free-credits-d1';

function linked(t: TestContext) {
  const f = market(t);
  const free = createSqliteCreditsD1();
  t.after(() => free.raw.close());
  const signup = monday - 55 * day;
  const spent = monday - 40 * day;
  const calls: string[] = [];
  const measure = async (input: string) => {
    calls.push(input);
    return grantConversion(free, input, monday);
  };
  const options = {
    ...config,
    GRANT_ATTRIBUTION_FROM: String(signup),
    GRANT_ATTRIBUTION: { measure },
  };
  const read = async (settings = options) =>
    gatewayTotals(f.db, monday, 7, settings);
  function add(i: number, paid?: number) {
    const owner = f.member(i, signup);
    f.sql
      .prepare('UPDATE user SET email=? WHERE id=?')
      .run('github-' + i + '@accounts.invalid', owner);
    f.sql
      .prepare('INSERT INTO product_paths VALUES(?,?,NULL,NULL)')
      .run(owner, signup + day);
    const grant = 'synthetic-grant-' + i;
    free.raw
      .prepare(
        "INSERT INTO credit_grants(id,buyer,budget_usd_micros,remaining_usd_micros,expires_at,created_at) VALUES(?,'same-buyer',5000000,0,?,?)",
      )
      .run(grant, spent + day, signup + 1);
    free.raw
      .prepare("INSERT INTO credit_claims VALUES(?,?,'sample',?)")
      .run(i, grant, signup + 1);
    free.raw
      .prepare(
        "INSERT INTO credit_reservations(id,grant_id,seller,model_id,input_usd_micros_per_million,output_usd_micros_per_million,reserved_usd_micros,actual_usd_micros,state,created_at,updated_at) VALUES(?,?,'seller-canary','model-canary',1,1,5000000,5000000,'reported',?,?)",
      )
      .run(grant, grant, spent - 1, spent);
    if (paid) {
      const order = crypto.randomUUID();
      f.sql
        .prepare(
          "INSERT INTO credit_orders(id,owner,method,cents,created) VALUES(?,?,'usdc',100,?)",
        )
        .run(order, owner, paid - 1);
      f.sql
        .prepare(
          "INSERT INTO credit_ledger(operation,owner,kind,ref,proof,amount,available,held,created) VALUES(?,?,'topup',?,?,1000000,1000000,0,?)",
        )
        .run('topup/' + order, owner, order, crypto.randomUUID(), paid);
    }
  }
  return { f, free, add, read, calls, options, spent, signup };
}

void test('a private one-read grant match separates purchases before exhaustion, mature conversions and subsidy per activated account', async (t) => {
  const { add, read, spent, calls } = linked(t);
  for (let i = 1; i <= 20; i++)
    add(i, spent + (i <= 12 ? day : i <= 17 ? -day : 30 * day));
  const data = await read();
  const totals = data.welcome;
  assert.ok(totals);
  assert.deepEqual(totals.exhaustion, {
    eligible: 20,
    prior: 5,
    converted: 12,
    p50: day,
    p95: day,
  });
  assert.deepEqual(totals.subsidy, {
    accounts: 20,
    activated: 20,
    reported: 100000000,
  });
  assert.doesNotMatch(
    JSON.stringify(data),
    /accounts.invalid|same-buyer|synthetic-grant|account-|canary|"match"|"nonce"/,
  );
  assert.equal(calls.length, 1);
  await read();
  assert.notEqual(calls[0], calls[1]);
  for (const body of calls)
    assert.doesNotMatch(
      body,
      /github|accounts.invalid|same-buyer|account-|synthetic|proof|owner|canary/i,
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
  assert.match(html, /After welcome credit runs out/);
  assert.match(html, /Welcome subsidy per activated account/);
  assert.match(html, /\$5\.00/);
});
void test('reserved balances, unresolved proof, time boundaries, sparse delays and pre-consent grants never count as paid conversion', async (t) => {
  const { f, free, add, read, spent, signup } = linked(t);
  for (let i = 1; i <= 14; i++) add(i, spent + day);
  free.raw.exec(
    "UPDATE credit_reservations SET state='reserved',actual_usd_micros=NULL WHERE id='synthetic-grant-1'",
  );
  free.raw
    .prepare(
      "UPDATE credit_reservations SET updated_at=? WHERE id='synthetic-grant-2'",
    )
    .run(monday - 29 * day);
  free.raw
    .prepare('UPDATE credit_claims SET created_at=? WHERE github_user_id=3')
    .run(signup - 1);
  free.raw
    .prepare(
      "UPDATE credit_grants SET created_at=? WHERE id='synthetic-grant-3'",
    )
    .run(signup - 1);
  f.sql.exec(
    "UPDATE credit_ledger SET proof=NULL WHERE owner='account-4';UPDATE credit_ledger SET proof='' WHERE owner='account-7';UPDATE credit_ledger SET amount=24 WHERE owner='account-5';DELETE FROM product_members WHERE owner='account-6'",
  );
  const totals = (await read()).welcome;
  assert.deepEqual(totals?.exhaustion, {
    eligible: 10,
    converted: 7,
    prior: 0,
    p50: null,
    p95: null,
  });
  free.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=1 WHERE id='synthetic-grant-10'",
  );
  assert.equal((await read()).welcome, null);
});
void test('grant reports are opt-in, guard the audience twice and isolate unavailable or forged replies', async (t) => {
  const { f, free, add, read, calls, options, signup } = linked(t);
  for (let i = 1; i <= 9; i++) add(i);
  assert.equal((await read()).welcome, null);
  add(10);
  assert.equal(
    (await read({ ...options, GRANT_ATTRIBUTION_FROM: '' })).welcome,
    null,
  );
  assert.equal(
    (await read({ ...options, GRANT_ATTRIBUTION_FROM: String(signup + 1) }))
      .welcome,
    null,
  );
  assert.equal(
    (await read({ ...options, PRODUCT_ANALYTICS: '0' })).welcome,
    null,
  );
  assert.equal(calls.length, 0);
  const data = await read();
  assert.ok(data.welcome);
  const original = calls[0];
  assert.ok(original);
  for (const input of [
    '{}',
    original.replace('"match"', '"email"'),
    original.replace('"paid":null', '"paid":-3'),
    original.slice(1),
    original + ' '.repeat(200000),
  ])
    assert.equal(await grantConversion(free, input, monday), null);
  assert.equal(await grantConversion(free, original, monday + day), null);
  for (const measure of [
    async () => {
      throw Error('hidden');
    },
    async () => ({ ...data.welcome, owner: 'secret' }),
    async () => ({ subsidy: null, exhaustion: { eligible: 8, converted: 9 } }),
  ]) {
    const report = await gatewayTotals(f.db, monday, 7, {
      ...options,
      GRANT_ATTRIBUTION: { measure },
    });
    assert.equal(report.welcome, null);
    assert.ok(report.friction);
  }
});

void test('private grant attribution pages both sources past 500 without averaging page percentiles or exposing small tails', async (t) => {
  const { add, read, spent, options, calls } = linked(t);
  for (let i = 1; i <= 1033; i++) add(i, spent + (i <= 975 ? day : 3 * day));
  const report = await read({
    ...options,
    ANALYTICS_ACCOUNTS: JSON.stringify(
      Array.from({ length: 1021 }, (_, i) => String(i + 1)),
    ),
  });
  assert.deepEqual(report.welcome?.exhaustion, {
    eligible: 1021,
    converted: 1021,
    prior: 0,
    p50: day,
    p95: day,
  });
  assert.equal(report.welcome?.subsidy?.reported, 1021 * 5000000);
  assert.ok(calls.every((body) => !body.includes('account-')));
});

void test('checking grant ownership uses an index instead of scanning every other claim', (t) => {
  const { free } = linked(t);
  const plan = free.raw
    .prepare(
      'EXPLAIN QUERY PLAN SELECT count(*)=1 AND min(created_at)=? FROM credit_claims WHERE grant_id=?',
    )
    .all(monday, 'sample');
  assert.ok(
    plan.some((row) => String(row.detail).includes('SEARCH credit_claims')),
  );
});

void test('reported spend after the UTC cutoff reconciles live balances without changing closed subsidy or exhaustion', async (t) => {
  const { add, read, free, spent } = linked(t);
  for (let i = 1; i <= 10; i++) add(i);
  free.raw.exec(
    'UPDATE credit_reservations SET actual_usd_micros=200000; UPDATE credit_grants SET remaining_usd_micros=4800000',
  );
  const closed = (await read()).welcome;
  assert.deepEqual(closed, {
    subsidy: { accounts: 10, activated: 10, reported: 2000000 },
    exhaustion: null,
  });
  free.raw
    .prepare(
      "INSERT INTO credit_reservations(id,grant_id,seller,model_id,input_usd_micros_per_million,output_usd_micros_per_million,reserved_usd_micros,actual_usd_micros,state,created_at,updated_at) VALUES('later','synthetic-grant-1','seller-canary','model-canary',1,1,100000,100000,'reported',?,?)",
    )
    .run(spent + day - 1, monday);
  free.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=4700000 WHERE id='synthetic-grant-1'",
  );
  assert.deepEqual((await read()).welcome, closed);
  assert.equal((await grantTotals(free, monday))?.consumed, 2100000);
  free.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=4800000 WHERE id='synthetic-grant-1'",
  );
  assert.equal((await read()).welcome, null);
});

void test('free credit balances hide non-integral rows even when their sum is exact', async (t) => {
  const { add, read, free, spent } = linked(t);
  for (let i = 1; i <= 10; i++) add(i);
  free.raw.exec(
    "UPDATE credit_reservations SET actual_usd_micros=2499999.5 WHERE id='synthetic-grant-1'",
  );
  free.raw
    .prepare(
      "INSERT INTO credit_reservations(id,grant_id,seller,model_id,input_usd_micros_per_million,output_usd_micros_per_million,reserved_usd_micros,actual_usd_micros,state,created_at,updated_at) VALUES('split','synthetic-grant-1','seller-canary','model-canary',1,1,3000000,2500000.5,'reported',?,?)",
    )
    .run(spent, spent + 1);
  assert.equal((await read()).welcome, null);
  assert.equal(await grantTotals(free, monday), null);
});

void test('an unused welcome grant contributes zero spend without hiding activated participants', async (t) => {
  const { add, read, free } = linked(t);
  for (let i = 1; i <= 10; i++) add(i);
  free.raw.exec(
    "DELETE FROM credit_reservations WHERE grant_id='synthetic-grant-1'; UPDATE credit_grants SET remaining_usd_micros=budget_usd_micros WHERE id='synthetic-grant-1'",
  );
  assert.deepEqual((await read()).welcome, {
    subsidy: { accounts: 10, activated: 10, reported: 45000000 },
    exhaustion: null,
  });
});

for (const mutation of [
  'UPDATE credit_reservations SET reserved_usd_micros=5000000.5',
  'UPDATE credit_reservations SET updated_at=created_at-1',
  'UPDATE credit_reservations SET updated_at=updated_at+0.5',
  'UPDATE credit_reservations SET created_at=1',
  'UPDATE credit_grants SET budget_usd_micros=5000000.5,remaining_usd_micros=0.5',
  'UPDATE credit_grants SET created_at=created_at+0.5',
  'UPDATE credit_grants SET expires_at=expires_at+0.5',
  'UPDATE credit_grants SET expires_at=created_at-1',
]) {
  void test(
    'the welcome panel and conversion report both reject inconsistent rows: ' +
      mutation,
    async (t) => {
      const { add, read, free } = linked(t);
      for (let i = 1; i <= 10; i++) add(i);
      assert.equal((await grantTotals(free, monday))?.consumed, 50000000);
      assert.ok((await read()).welcome);
      free.raw.exec(mutation);
      assert.equal((await read()).welcome, null);
      assert.equal(await grantTotals(free, monday), null);
    },
  );
}

for (const [field, mutation] of [
  [
    'fractional issue',
    "UPDATE credit_grants SET created_at=created_at+0.5 WHERE id='synthetic-grant-11'",
  ],
  [
    'mismatched issue',
    "UPDATE credit_grants SET created_at=created_at+1 WHERE id='synthetic-grant-11'",
  ],
  [
    'claim before signup with later issuance',
    'UPDATE credit_claims SET created_at=created_at-2 WHERE github_user_id=11',
  ],
  [
    'claim outside the lower cutoff with issuance in the window',
    'UPDATE credit_claims SET created_at=0 WHERE github_user_id=11',
  ],
  [
    'claim at the upper cutoff with issuance in the window',
    'UPDATE credit_claims SET created_at=' +
      monday +
      ' WHERE github_user_id=11',
  ],
  [
    'fractional claim',
    'UPDATE credit_claims SET created_at=created_at+0.5 WHERE github_user_id=11',
  ],
  [
    'reservation at expiry',
    "UPDATE credit_grants SET expires_at=(SELECT created_at FROM credit_reservations WHERE grant_id=credit_grants.id) WHERE id='synthetic-grant-11'",
  ],
  [
    'reservation after expiry',
    "UPDATE credit_grants SET expires_at=(SELECT created_at-1 FROM credit_reservations WHERE grant_id=credit_grants.id) WHERE id='synthetic-grant-11'",
  ],
] as const) {
  void test(
    'one inconsistent grant among eleven cannot leave a partial report: ' +
      field,
    async (t) => {
      const { add, read, free } = linked(t);
      for (let i = 1; i <= 11; i++) add(i);
      assert.equal((await read()).welcome?.subsidy?.accounts, 11);
      assert.equal((await grantTotals(free, monday))?.consumed, 55000000);
      free.raw.exec(mutation);
      assert.deepEqual(
        [(await read()).welcome, await grantTotals(free, monday)],
        [null, null],
      );
    },
  );
}

void test('a reservation made before expiry can be reported after expiry', async (t) => {
  const { add, read, free, spent } = linked(t);
  for (let i = 1; i <= 11; i++) add(i);
  free.raw.prepare('UPDATE credit_grants SET expires_at=?').run(spent);
  free.raw
    .prepare('UPDATE credit_reservations SET updated_at=?')
    .run(spent + 1);
  assert.equal((await read()).welcome?.subsidy?.reported, 55000000);
  assert.equal((await grantTotals(free, monday))?.consumed, 55000000);
});
