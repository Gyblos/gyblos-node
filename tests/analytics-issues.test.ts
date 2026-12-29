import assert from 'node:assert/strict';
import { test } from 'node:test';

import { operator } from './support/analytics-admin';
import {
  capture,
  config,
  day,
  hour,
  market,
  monday,
  week,
} from './support/analytics-market';

async function display(network: unknown) {
  const page = await operator();
  return (
    await page(
      '/',
      async () => ({
        through: monday,
        cohorts: [],
        active: null,
        events: [],
        loginClicks: null,
      }),
      async () => network,
    )
  ).text();
}
void test('attempt outcomes reconcile with successful sessions, including recent attempts and late success, with a ten-account denominator', async (t) => {
  const f = market(t);
  const at = monday - day;
  const reasons = ['declined', 'cancelled', 'expired', 'failed', 'denied'];
  for (let i = 1; i <= 10; i++) {
    const owner = f.member(i, at);
    f.sql
      .prepare(
        'INSERT INTO product_visits VALUES(?,?,?,(SELECT person FROM product_members WHERE owner=?))',
      )
      .run(owner, owner, at, owner);
    f.sql
      .prepare('INSERT INTO product_logins VALUES(?,?,?,?,1)')
      .run(owner, owner, at, at + 100);
    f.sql
      .prepare('INSERT INTO product_logins VALUES(?,?,?,NULL,NULL)')
      .run('drop-' + owner, owner, i === 10 ? monday - 1 : at);
    f.sql.prepare("INSERT INTO product_exits VALUES(?,'failed')").run(owner);
    const reason = reasons[i - 1];
    if (reason)
      f.sql
        .prepare('INSERT INTO product_exits VALUES(?,?)')
        .run('drop-' + owner, reason);
  }
  const data = await f.report();
  assert.deepEqual(data.logins?.exits, {
    declined: 1,
    cancelled: 1,
    expired: 1,
    failed: 1,
    denied: 1,
    pending: 1,
    abandoned: 4,
  });
  const html = await display({ ...data, asOf: monday });
  assert.match(html, /Declined callback/);
  assert.match(html, /No terminal response/);
  assert.match(html, /Technical failure/);
  const invalid = await display({
    ...data,
    asOf: monday,
    logins: {
      ...data.logins,
      exits: { ...data.logins?.exits, abandoned: 1000 },
    },
  });
  assert.doesNotMatch(invalid, /Declined callback/);
});
void test('each outcome needs ten distinct eligible members in the selected complete days and hides after withdrawal', async (t) => {
  const f = market(t);
  const insert = f.sql.prepare(
    'INSERT INTO product_activities VALUES(?,?,?,?)',
  );
  for (let i = 1; i <= 11; i++) {
    const owner = f.member(i, monday - 2 * week);
    insert.run(owner, monday - week, 'byok_saved', 2);
    insert.run(owner, monday - day, 'byok_saved', 3);
    insert.run(owner, monday, 'byok_removed', 7);
    insert.run(owner, monday - week - day, 'claim_full', 1);
    insert.run(owner, monday - day, 'free-text-canary', 1);
    if (i < 11) insert.run(owner, monday - day, 'claim_young', 1);
    if (i < 10) insert.run(owner, monday - day, 'byok_save_failed', 100);
  }
  const data = await f.report();
  assert.deepEqual(
    data.activities?.map((row) => ({ ...row })),
    [
      { kind: 'byok_saved', accounts: 11, total: 55 },
      { kind: 'claim_young', accounts: 10, total: 10 },
    ],
  );
  const html = await display({ ...data, asOf: monday });
  assert.match(html, /Provider key saved/);
  assert.match(html, /GitHub account too new/);
  assert.doesNotMatch(html, /free-text-canary|account-1/);
  assert.doesNotMatch(
    await display({
      ...data,
      asOf: monday,
      activities: [{ kind: 'byok_saved', accounts: 9, total: 1000 }],
    }),
    /Provider key saved/,
  );
  f.sql.exec("DELETE FROM product_members WHERE owner='account-1'");
  assert.equal((await f.report()).activities?.length, 1);
  assert.equal(
    (await f.report(monday, { ...config, PRODUCT_ANALYTICS: '0' })).activities,
    null,
  );
});
function open(f: ReturnType<typeof market>, i: number, due: boolean) {
  const at = monday - i * hour;
  const owner = f.member(i, at - day);
  const id = capture(f, owner, at);
  f.sql.prepare("DELETE FROM credit_ledger WHERE operation='end/'||?").run(id);
  f.sql
    .prepare(
      'UPDATE managed_calls SET resolved=NULL,cost=NULL,review=? WHERE id=?',
    )
    .run(due ? monday : monday + hour, id);
  return id;
}
void test('open holds show age, maximum reserved and due amounts with independent suppression and exclude resolved work', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 9; i++) open(f, i, true);
  const first = await f.report();
  assert.equal(first.attention.holds, null);
  const fresh = open(f, 10, false);
  capture(f, f.member(11, monday - week), monday - 4 * day);
  const next = await f.report();
  assert.deepEqual(
    { ...next.attention.holds },
    { accounts: 10, calls: 10, amount: 50000, oldest: 10 * hour },
  );
  assert.equal(next.attention.due, null);
  f.sql
    .prepare('UPDATE managed_calls SET review=? WHERE id=?')
    .run(monday, fresh);
  const data = await f.report();
  assert.deepEqual(
    { ...data.attention.due },
    { accounts: 10, calls: 10, amount: 50000, oldest: 10 * hour },
  );
  const html = await display({ ...data, asOf: monday });
  assert.match(html, /Open reservations/);
  assert.match(html, /Due for review/);
  assert.match(html, /10 h/);
  assert.doesNotMatch(html, /private-batch|account-\d/);
  f.sql
    .prepare('UPDATE managed_calls SET ceiling=ceiling+1 WHERE id=?')
    .run(fresh);
  assert.equal((await f.report()).attention.holds, null);
});
void test('review totals match original card credits once, event reasons need consent, and losses cannot be inferred from face value', async (t) => {
  const f = market(t);
  for (let i = 1; i <= 11; i++) {
    const at = monday - day;
    const owner = f.member(i, at - day);
    const id = 'order-' + capture(f, owner, at);
    const proof = 'card/pi_synthetic-' + i;
    f.sql.prepare("UPDATE credit_orders SET method='card' WHERE id=?").run(id);
    f.sql
      .prepare('UPDATE credit_ledger SET proof=? WHERE ref=?')
      .run(proof, id);
    f.sql
      .prepare('INSERT INTO credit_reviews VALUES(?,?,?)')
      .run(proof, owner, at + hour);
    f.sql
      .prepare(
        "INSERT INTO product_reviews(id,owner,reason,created) VALUES(?,?,'dispute',?)",
      )
      .run(id, owner, at + hour);
    if (i < 10)
      f.sql
        .prepare(
          "INSERT INTO product_reviews(id,owner,reason,created) VALUES(?,?,'refund',?)",
        )
        .run(id, owner, at + hour);
  }
  f.sql
    .prepare("INSERT INTO credit_reviews VALUES('card/pi_unmatched',NULL,?)")
    .run(monday - week);
  const data = await f.report();
  assert.deepEqual(
    { ...data.attention.reviews },
    { accounts: 11, orders: 11, associated: 11000000, oldest: day - hour },
  );
  assert.deepEqual(
    data.attention.reasons.map((row) => ({ ...row })),
    [{ reason: 'dispute', accounts: 11, orders: 11 }],
  );
  const html = await display({ ...data, asOf: monday });
  assert.match(html, /Card orders under review/);
  assert.match(html, /Dispute reported/);
  assert.doesNotMatch(html, /Refund reported|pi_|account-\d/);
  const off = await f.report(monday, { ...config, PRODUCT_ANALYTICS: '0' });
  assert.deepEqual(off.attention.reasons, []);
  assert.ok(off.attention.reviews);
  f.sql.exec(
    "UPDATE credit_orders SET cents=1 WHERE owner IN ('account-1','account-2')",
  );
  assert.equal((await f.report()).attention.reviews, null);
});
