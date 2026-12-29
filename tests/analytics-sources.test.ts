import assert from 'node:assert/strict';
import test from 'node:test';

import { grantTotals } from '@gyblos/free-credits/operator';
import { gatewayTotals } from '@gyblos/gateway/operator';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const now = 21000 * 86400000;
void test('welcome usage separates reservations from consumption, spendable and expired balances', async (t) => {
  const db = createSqliteCreditsD1();
  t.after(() => db.raw.close());
  const insert = db.raw.prepare(
    'INSERT INTO credit_grants(id,buyer,budget_usd_micros,remaining_usd_micros,expires_at,created_at) VALUES(?,?,5000000,5000000,?,0)',
  );
  for (let i = 0; i < 9; i++)
    insert.run(String(i), 'buyer-' + i, i === 0 ? now : now + 1);
  assert.equal(await grantTotals(db, now), null);
  insert.run('9', 'buyer-9', now + 1);
  assert.equal(await grantTotals(db, now), null);
  db.raw.exec(
    "INSERT INTO credit_claims SELECT CAST(id AS INTEGER)+1,id,'sample',created_at FROM credit_grants;UPDATE credit_grants SET buyer='one-shared-node'",
  );

  db.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=4500000 WHERE id='1'; INSERT INTO credit_reservations(id,grant_id,seller,model_id,input_usd_micros_per_million,output_usd_micros_per_million,reserved_usd_micros,actual_usd_micros,state,created_at,updated_at) VALUES('r','1','seller','model',1,1,500000,NULL,'reserved',0,0)",
  );
  const held = await grantTotals(db, now);
  assert.equal(held?.reserved, 500000);
  assert.equal(held?.consumed, 0);
  assert.equal(held?.spendable, 44500000);
  assert.equal(held?.expired, 5000000);
  db.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=4800000 WHERE id='1';UPDATE credit_reservations SET state='reported',actual_usd_micros=200000",
  );
  const spent = await grantTotals(db, now);
  const { grantReport } = await import('@gyblos/free-credits/operator');
  const first = await grantReport(db, now);
  const observed = t.mock.method(db, 'prepare');
  assert.deepEqual(await grantReport(db, now + 299999), first);
  assert.ok(first && first.asOf === now);
  assert.ok(
    !observed.mock.calls.some((call) =>
      call.arguments[0].includes('credit_usage_totals'),
    ),
  );
  assert.equal(spent?.consumed, 200000);
  assert.equal(spent?.spendable, 44800000);
  assert.equal(spent?.reserved, 0);
  db.raw.exec(
    "UPDATE credit_grants SET remaining_usd_micros=remaining_usd_micros+1 WHERE id='1';UPDATE credit_grants SET remaining_usd_micros=remaining_usd_micros-1 WHERE id='2'",
  );
  assert.equal(await grantTotals(db, now), null);
  assert.equal(await grantReport(db, now + 300000), null);
});
void test('operational totals use the latest balance per owner, suppress rare routes and skip order starts', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/gateway/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const user = db.raw.prepare('INSERT INTO user VALUES(?,?,?,1,NULL,0,0)');
  const ledger = db.raw.prepare(
    'INSERT INTO credit_ledger(operation,owner,kind,ref,amount,available,held,created) VALUES(?,?,?,?,?,?,?,?)',
  );
  for (let i = 0; i < 10; i++) {
    const id = 'private-' + i;
    user.run(id, id, id);
    db.raw
      .prepare(
        "INSERT INTO credit_orders(id,owner,method,cents,created) VALUES(?,?,'card',1000,?)",
      )
      .run('order' + i, id, now - 11);
    ledger.run(
      'topup/order' + i,
      id,
      'topup',
      'order' + i,
      10000000,
      10000000,
      0,
      now - 10,
    );
    db.raw
      .prepare('UPDATE credit_ledger SET proof=? WHERE owner=?')
      .run('card/sample-' + i, id);
    ledger.run(
      'hold/call' + i,
      id,
      'hold',
      'call' + i,
      2000000,
      8000000,
      2000000,
      now - 9,
    );
    ledger.run(
      'end/call' + i,
      id,
      'capture',
      'call' + i,
      1250000,
      8750000,
      0,
      now - 8,
    );
    ledger.run(
      'hold/open' + i,
      id,
      'hold',
      'open' + i,
      500000,
      8250000,
      500000,
      now - 7,
    );
    db.raw
      .prepare(
        "INSERT INTO requests(id,owner,key_id,provider,model,status,started) VALUES(?,?,'key','openai','hidden','ok',?)",
      )
      .run(id, id, now - 1);
  }
  db.raw.exec(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started) VALUES('extra','private-0','key','openrouter','secret','ok'," +
      (now - 1) +
      ')',
  );
  const result = await gatewayTotals(db, now);
  assert.equal(result.money?.available, 82500000);
  assert.equal(result.money?.held, 5000000);
  assert.equal(result.money?.consumed, 12500000);
  assert.equal(result.money?.orders, 10);
  assert.equal(result.money?.payers, 10);
  assert.equal(result.routes.length, 1);
  assert.equal(result.routes[0]?.accounts, 10);
  assert.doesNotMatch(JSON.stringify(result), /private-|secret|hidden/);
  const options = { REPORTS_ENABLED: '1' };
  const current = await gatewayTotals(db, now, 7, options);
  assert.equal(current.balanceAsOf, now);
  assert.equal(current.money?.available, 82500000);
  const read = t.mock.method(db, 'prepare');
  const next = await gatewayTotals(db, now + 299999, 7, options);
  assert.equal(next.balanceAsOf, now);
  assert.deepEqual({ ...next.money }, { ...current.money });
  assert.ok(
    !read.mock.calls.some((call) =>
      call.arguments[0].includes('lag(l.available'),
    ),
  );
  db.raw.exec("UPDATE credit_orders SET cents=cents+1 WHERE owner='private-0'");
  assert.equal((await gatewayTotals(db, now + 300000, 7, options)).money, null);
  assert.equal((await gatewayTotals(db, now)).money, null);
  db.raw.exec(
    "UPDATE credit_orders SET cents=cents-1 WHERE owner='private-0';UPDATE credit_ledger SET available=available+1,held=held-1 WHERE operation='hold/open0'",
  );
  assert.equal((await gatewayTotals(db, now)).money, null);
  db.raw.exec(
    "UPDATE credit_ledger SET available=available-1,held=held+1 WHERE operation='hold/open0';UPDATE credit_ledger SET held=held-1 WHERE operation='hold/call0'",
  );
  assert.equal((await gatewayTotals(db, now)).money, null);
});

void test('verified login completions require ten distinct members and a matching lookback, never consumer identifiers', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/gateway/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const day = 86400000;
  const through = Date.UTC(2026, 11, 28);
  const pre = through - 10 * day;
  for (let i = 0; i < 10; i++) {
    const id = 'sensitive-' + i;
    db.raw.prepare('INSERT INTO user VALUES(?,?,?,1,NULL,0,0)').run(id, id, id);
    db.raw
      .prepare('INSERT INTO product_members VALUES(?,?,?)')
      .run(id, id, pre);
    db.raw
      .prepare('INSERT INTO product_visits VALUES(?,?,?,?)')
      .run(id, id, pre, id);
    db.raw
      .prepare('INSERT INTO product_logins VALUES(?,?,?,?,?)')
      .run(id, id, pre, pre + 250, 1);
    db.raw
      .prepare('INSERT INTO product_logins VALUES(?,?,?,NULL,NULL)')
      .run('drop-' + id, id, pre);
  }
  const recent = await gatewayTotals(db, through);
  assert.equal(recent.logins, null);
  const report = await gatewayTotals(db, through, 14);
  assert.equal(report.days, 14);
  assert.deepEqual(
    { ...report.logins },
    {
      attempts: 20,
      completed: 10,
      accounts: 10,
      registered: 10,
      exits: {
        declined: 0,
        cancelled: 0,
        denied: 0,
        expired: 0,
        failed: 0,
        abandoned: 10,
        pending: 0,
      },
    },
  );
  assert.doesNotMatch(JSON.stringify(report), /sensitive-/);
  db.raw.prepare("DELETE FROM product_members WHERE owner='sensitive-0'").run();
  assert.equal((await gatewayTotals(db, through, 14)).logins, null);
  await assert.rejects(gatewayTotals(db, through, 30));
});
