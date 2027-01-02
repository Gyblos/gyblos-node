import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { readDashboard } from '@gyblos/analytics/app';
import { gatewayTotals } from '@gyblos/gateway/operator';
import type { Capture } from '@gyblos/gateway/reconciliation';

import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { operator } from './support/analytics-admin';
import { chain, now, pilot, through } from './support/analytics-channel';
import { capture, config, day, hour, market } from './support/analytics-market';
import { createSqliteCreditsD1 } from './support/free-credits-d1';

async function audit(t: TestContext, n = 10, native = false, accounts = n) {
  const f = market(t);
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const p = pilot();
  const sample = native
    ? (await p.native()).items[0]!.capture
    : (await p.merchant()).items[0]!.captures[0]!;
  const users = Array.from({ length: accounts }, (_, i) =>
    f.member(i + 1, through - 2 * day),
  );
  const ids = Array.from({ length: n }, (_, i) =>
    capture(
      f,
      users[i % accounts]!,
      sample.resolved - 100 + (native ? 100 * i : 0),
      {
        node: p.pin.seller,
        amount: sample.cost,
        approved: Number(sample.approved),
        latency: 100,
      },
    ),
  );
  const channel = native ? await p.native(n, ids) : await p.merchant(n, ids);
  const captures = channel.items.flatMap<Capture>((item) =>
    'capture' in item ? [item.capture] : item.captures,
  );
  for (const row of captures) {
    f.sql
      .prepare(
        'UPDATE managed_calls SET transport=?,batch_id=?,model=?,input=?,output=?,deposit=?,cumulative=?,input_rate=?,output_rate=? WHERE id=?',
      )
      .run(
        native ? 'native' : 'https',
        row.batch,
        row.model,
        row.input,
        row.output,
        row.deposit,
        row.cumulative,
        row.inputRate,
        row.outputRate,
        row.id,
      );
    f.sql
      .prepare('UPDATE requests SET input=?,output=? WHERE id=?')
      .run(row.input, row.output, row.id);
  }
  const result = async (total: number, seal: boolean, payout = true) =>
    (
      await reconcile(
        { through, channels: [channel] },
        now,
        (await chain(p.pin, total, seal, payout)).rpc,
      )
    ).statement;
  const total = Number(channel.voucher.maxClaimableAmount);
  const statement = await result(total, true);
  assert.ok(statement);
  const reads: string[] = [];
  const report = (value: unknown, days = 7) =>
    gatewayTotals(f.db, now, days, {
      ...config,
      SETTLEMENT_AUDITS: {
        get: async (key: string) => {
          reads.push(key);
          if (value instanceof Error) throw value;
          return value === null ? null : JSON.stringify(value);
        },
      },
    });
  const view = await operator();
  const page = async (value: unknown, days = 7) => {
    const response = await view(
      '/?days=' + days,
      async () =>
        readDashboard(
          { ANALYTICS_DB: db, ANALYTICS_ENABLED: '1', REPORTS_ENABLED: '1' },
          'reader-12',
          now,
          days,
        ),
      async () => ({ ...(await report(value, days)), asOf: now }),
    );
    assert.equal(response.status, 200);
    return response.text();
  };
  return {
    ...f,
    market: f,
    statement,
    reads,
    report,
    page,
    result,
    total,
    ids,
  };
}
void test('Data Health binds finalized amounts to every captured request on the same closed day independently of CHANNEL_SNAPSHOT', async (t) => {
  const f = await audit(t);
  const report = await f.report(f.statement);
  const data = report.settlement;
  assert.ok(data);
  assert.equal(data.approvedAtomic, f.total);
  assert.equal(data.settledAtomic, f.total);
  assert.equal(data.capturedMicros, report.money?.consumed);
  assert.equal(data.distributed, true);
  assert.equal(data.asOf, now);
  assert.deepEqual(f.reads, ['settlement/' + through]);
  assert.equal(report.economics.capital, null);
  const page = await f.page(f.statement);
  assert.match(page, /Distribution matched/);
  assert.match(page, /Last reconciliation/);
  assert.match(page, /Approved less settled/);
  assert.ok(page.includes((f.total / 1e6).toFixed(6) + ' USDC'));
  assert.ok(
    page.includes((f.statement.capturedMicros / 1e6).toFixed(6) + ' USD'),
  );
  assert.ok(page.includes('0.000000 USDC'));
  for (const secret of [...f.ids, f.statement.fingerprint, 'private-batch'])
    assert.ok(!page.includes(secret));
  assert.ok(!JSON.stringify(report).includes(f.statement.fingerprint));
});
void test('pending approvals remain visible, missing or stale evidence never becomes zero, and disbursement mismatches trigger reconciliation', async (t) => {
  const f = await audit(t);
  const pending = await f.result(0, false);
  assert.match(await f.page(pending), /Settlement pending/);
  assert.equal((await f.report(pending)).settlement?.settledAtomic, 0);
  const bad = await f.result(f.total, true, false);
  assert.match(await f.page(bad), /Reconciliation required/);
  for (const entry of [
    null,
    new Error('private-canary'),
    { ...f.statement, asOf: now + 1 },
    { ...f.statement, asOf: now - hour - 1 },
    { ...f.statement, through: through - day },
    { ...f.statement, account: 'private-canary' },
    { ...f.statement, settledAtomic: f.total + 1 },
  ]) {
    const page = await f.page(entry);
    assert.match(page, /Settlement unverified/);
    assert.doesNotMatch(page, /private-canary|Distribution matched/);
    assert.equal((await f.report(entry)).settlement?.settledAtomic, null);
  }
});
void test('a changed capture with the same count and total still fails correlation, and ledger drift cannot be masked by a settlement', async (t) => {
  const f = await audit(t);
  f.sql
    .prepare('UPDATE managed_calls SET batch_id=? WHERE id=?')
    .run('a'.repeat(32), f.ids[0]!);
  const mismatch = await f.report(f.statement);
  assert.equal(mismatch.settlement?.mismatch, true);
  assert.equal(mismatch.settlement?.settledAtomic, null);
  assert.match(await f.page(f.statement), /Reconciliation required/);
  f.sql
    .prepare('UPDATE managed_calls SET cost=cost+1 WHERE id=?')
    .run(f.ids[1]!);
  const broken = await f.report(f.statement);
  assert.equal(broken.economics.mismatch, true);
  assert.match(await f.page(f.statement), /Reconciliation required/);
});
void test('yesterday’s reconciliation stays independent of older discrepancies in the selected margin window', async (t) => {
  const f = await audit(t);
  const id = capture(
    f.market,
    f.member(11, through - 10 * day),
    through - 9 * day,
  );
  f.sql.prepare('UPDATE managed_calls SET cost=cost+1 WHERE id=?').run(id);
  const short = await f.report(f.statement, 7);
  const long = await f.report(f.statement, 14);
  assert.equal(short.economics.mismatch, false);
  assert.equal(long.economics.mismatch, true);
  assert.equal(short.settlement?.distributed, true);
  assert.deepEqual(long.settlement, short.settlement);
  const page = await f.page(f.statement, 14);
  assert.match(page, /Margins withheld/);
  assert.match(page, /Distribution matched/);
  assert.doesNotMatch(page, /Reconciliation required/);
  f.sql
    .prepare('UPDATE managed_calls SET resolved=? WHERE id=?')
    .run(through - 1, id);
  const today = await f.report(f.statement);
  assert.equal(today.settlement?.mismatch, true);
  assert.equal(today.settlement?.settledAtomic, null);
  assert.match(await f.page(f.statement), /Reconciliation required/);
});

void test('changed effective rates or inference token counts block a false distribution match at the original amount', async (t) => {
  const f = await audit(t);
  f.sql
    .prepare("UPDATE managed_calls SET output_rate='9000000' WHERE id=?")
    .run(f.ids[0]!);
  assert.match(await f.page(f.statement), /Reconciliation required/);
  f.sql
    .prepare("UPDATE managed_calls SET output_rate='7000000' WHERE id=?")
    .run(f.ids[0]!);
  f.sql
    .prepare('UPDATE requests SET output=output+1 WHERE id=?')
    .run(f.ids[0]!);
  assert.match(await f.page(f.statement), /Reconciliation required/);
});
void test('an unresponsive evidence binding leaves the private dashboard available with an unverified settlement', async (t) => {
  const f = await audit(t);
  const stalled = new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve(JSON.stringify(f.statement)), 1500);
    t.after(() => clearTimeout(timer));
  });
  const report = await gatewayTotals(f.db, now, 7, {
    ...config,
    SETTLEMENT_AUDITS: { get: () => stalled },
  });
  assert.ok(report.settlement);
  assert.equal(report.settlement.asOf, null);
  assert.equal(report.settlement.settledAtomic, null);
  assert.equal(report.settlement.mismatch, false);
  assert.ok(report.money);
});

void test('ten native Iroh captures bind without batch IDs and ten requests by one customer never grant dashboard access', async (t) => {
  const native = await audit(t, 10, true);
  assert.equal(
    (await native.report(native.statement)).settlement?.distributed,
    true,
  );
  native.sql
    .prepare("UPDATE managed_calls SET transport='https' WHERE id=?")
    .run(native.ids[0]!);
  assert.equal(
    (await native.report(native.statement)).settlement?.mismatch,
    true,
  );
  const shared = await audit(t, 10, false, 1);
  assert.equal((await shared.report(shared.statement)).settlement, null);
  assert.equal(shared.reads.length, 0);
});

void test('fewer than ten independent accounts withhold all settlement details before reading private evidence', async (t) => {
  const f = await audit(t, 9);
  assert.equal((await f.report(f.statement)).settlement, null);
  const page = await f.page(f.statement);
  assert.doesNotMatch(page, /Distribution matched|Last reconciliation/);
  assert.deepEqual(f.reads, []);
});

void test('Data Health reconciles the recorded cache subset and price independently of monetary totals', async (t) => {
  const f = await audit(t, 10, true);
  const id = f.ids[0]!;
  const mismatch = async () =>
    (await f.report(f.statement)).settlement?.mismatch;
  assert.equal(await mismatch(), false);
  f.sql.prepare('UPDATE managed_calls SET cached_input=0 WHERE id=?').run(id);
  assert.equal(await mismatch(), true);
  f.sql.prepare('UPDATE requests SET cached_input=0 WHERE id=?').run(id);
  assert.equal(await mismatch(), true);
  f.sql
    .prepare(
      'UPDATE managed_calls SET cached_input=NULL,cached_input_rate=input_rate WHERE id=?',
    )
    .run(id);
  f.sql.prepare('UPDATE requests SET cached_input=NULL WHERE id=?').run(id);
  assert.equal(await mismatch(), true);
});

void test('a verified zero capture never changes paid coverage or brings the paying cohort up to ten', async (t) => {
  for (const size of [9, 10]) {
    const f = await audit(t, size);
    const owner = f.member(42, through - 2 * day);
    const id = capture(f.market, owner, through - hour, {
      amount: 0,
      approved: 0,
    });
    f.sql
      .prepare('UPDATE managed_calls SET output=0,batch_id=? WHERE id=?')
      .run('ab'.repeat(16), id);
    f.sql.prepare('UPDATE requests SET output=0 WHERE id=?').run(id);
    const data = (await f.report(f.statement)).settlement;
    if (size === 9) assert.equal(data, null);
    else {
      assert.equal(data?.requests, 10);
      assert.equal(data?.mismatch, false);
      f.sql.prepare("UPDATE managed_calls SET approved='1' WHERE id=?").run(id);
      assert.equal((await f.report(f.statement)).settlement?.mismatch, true);
    }
  }
});
