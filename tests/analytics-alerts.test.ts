import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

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

function example(t: TestContext) {
  const f = market(t);
  const hours = f.sql.prepare('INSERT INTO product_coverage VALUES(?,1,1)');
  for (let at = monday - 3 * week; at < monday; at += hour) hours.run(at);
  for (let i = 1; i <= 20; i++) {
    for (const current of [false, true]) {
      const at = monday - (current ? week : 2 * week) + hour;
      const signup = at - week;
      const id = f.member(current ? i : i + 20, signup);
      f.key(id, signup + 1);
      if (!current || i <= 17) f.request(id, signup + hour);
      capture(f, id, at, {
        approved: current ? 1350 : 1000,
        ttft: current ? 300 : 100,
      });
      if (current)
        f.request(id, at + hour, {
          provider: 'managed',
          model: 'first',
          status: 'error',
          code: 429,
        });
      const order = crypto.randomUUID();
      f.sql
        .prepare(
          "INSERT INTO credit_orders(id,owner,method,cents,created,checkout) VALUES(?,?,'card',100,?,?)",
        )
        .run(order, id, at, order);
      if (i <= (current ? 5 : 2))
        f.sql
          .prepare('INSERT INTO product_checkout VALUES(?,?,?,?)')
          .run(order, id, i === 1 ? 'expired' : 'failed', at + 1);
    }
  }
  return f;
}
async function render(data: unknown, asOf = Date.now()) {
  const view = await operator();
  const report = {
    through: asOf - (asOf % day),
    cohorts: [],
    events: [],
    active: null,
    loginClicks: null,
  };
  const response = await view(
    '/',
    async () => report,
    async () => Object.assign({ asOf }, data),
  );
  return response.text();
}
void test('private alerts compare aligned full UTC weeks and show evidence at the activation and TTFT thresholds', async (t) => {
  const f = example(t);
  const data = await f.report(monday + 5 * day);
  const items = data.comparison;
  assert.ok(items);
  assert.equal(items.through, monday);
  assert.equal(items.previous.activation?.activated, 20);
  assert.equal(items.latest.activation?.activated, 17);
  assert.equal(items.latest.cards?.failed, 4);
  assert.equal(items.previous.cards?.failed, 1);
  assert.equal(items.latest.capacity[0]?.rejected, 20);
  assert.equal(items.latest.latency[0]?.p95, 300);
  const html = await render(data);
  for (const phrase of [
    'Weekly alerts',
    'Activation fell',
    'p95 tripled',
    'Negative authorized margin',
    'Failed checkout rate rose',
    'Consider more capacity',
    'seller-01',
    'managed/first',
  ])
    assert.ok(html.includes(phrase), phrase);
  assert.doesNotMatch(html, /private-batch|account-|a{64}|<script/);
});
void test('one missed heartbeat or a stale delivery queue suspends alerts even with plenty of requests', async (t) => {
  const f = example(t);
  f.sql.prepare('DELETE FROM product_coverage WHERE hour=?').run(monday - hour);
  assert.equal((await f.report()).comparison, null);
  f.sql
    .prepare('INSERT INTO product_coverage VALUES(?,1,1)')
    .run(monday - hour);
  const data = await f.report();
  assert.ok(data.comparison);
  const lag = await render({
    ...data,
    queue: { lagging: true, erasing: false },
  });
  assert.doesNotMatch(lag, /Activation fell|p95 tripled/);
  const stale = await render(data, monday - 2 * week);
  assert.doesNotMatch(stale, /Activation fell|p95 tripled/);
  const disabled = await f.report(monday, {
    ...config,
    PRODUCT_ANALYTICS: '0',
  });
  assert.equal(disabled.comparison, null);
});
void test('sparse accounts, invalid timings, incomplete signup coverage and credited orders do not produce misleading alerts', async (t) => {
  const f = example(t);
  f.sql
    .prepare('DELETE FROM product_coverage WHERE hour=?')
    .run(monday - 3 * week);
  f.sql
    .prepare(
      'UPDATE inference_timings SET finalized=0 WHERE id IN (SELECT id FROM requests WHERE started>=? LIMIT 1000)',
    )
    .run(monday - week);
  f.sql.exec(
    "INSERT INTO credit_ledger(operation,owner,kind,ref,proof,amount,available,held,created) SELECT 'topup/'||id,owner,'topup',id,id,1000000,1000000,0,created FROM product_checkout WHERE reason='failed'",
  );
  const current = await f.report();
  assert.equal(current.comparison?.previous.activation, null);
  assert.deepEqual(current.comparison?.latest.latency, []);
  assert.equal(current.comparison?.latest.cards?.failed, 0);
  f.sql.exec(
    'UPDATE credit_ledger SET proof=NULL WHERE ref IN (SELECT id FROM product_checkout)',
  );
  const incomplete = await f.report();
  assert.equal(incomplete.comparison?.latest.cards, null);
  assert.ok(incomplete.comparison?.latest.capacity.length);
  f.sql
    .prepare('UPDATE product_coverage SET orders=0 WHERE hour=?')
    .run(monday - hour);
  assert.equal((await f.report()).comparison?.latest.cards, null);
  f.sql.exec(
    'DELETE FROM product_members WHERE CAST(substr(owner,9) AS INTEGER)>9',
  );
  const data = await f.report();
  assert.deepEqual(data.comparison?.latest.capacity, []);
  const html = await render(data);
  assert.doesNotMatch(
    html,
    /Activation fell|p95 tripled|Failed checkout rate rose|Consider more capacity/,
  );
});
void test('alert thresholds use rates rather than counts, require valid denominators and reject bad financial evidence', async (t) => {
  const f = example(t);
  f.request('account-18', monday - 2 * week + day);
  f.sql
    .prepare(
      'UPDATE inference_timings SET first_output=299 WHERE first_output=300',
    )
    .run();
  f.sql
    .prepare('UPDATE managed_calls SET approved=NULL WHERE created>=?')
    .run(monday - week);
  f.sql.exec("UPDATE product_checkout SET reason='expired'");
  f.sql.exec('DELETE FROM requests WHERE code=429');
  const report = await f.report();
  const html = await render(report);
  assert.match(html, /Weekly alerts/);
  assert.doesNotMatch(
    html,
    /Activation fell|p95 tripled|Negative authorized margin|Failed checkout rate rose|Consider more capacity/,
  );
});
