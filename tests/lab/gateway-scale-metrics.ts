import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { readDashboard } from '@gyblos/analytics/app';
import { gatewayTotals } from '@gyblos/gateway/operator';
import { EVENT } from '@gyblos/sdk-analytics';

import { day } from '../support/analytics-market';
import { journey } from '../support/gateway-journey';
import type { openGateway } from '../support/gateway-open';
import type { scaleTotals } from './gateway-scale-usage';

type Totals = ReturnType<typeof scaleTotals>;

type Gateway = Awaited<ReturnType<typeof openGateway>>;

function through(row: Record<string, unknown>) {
  const at = row.occurred;
  assert.ok(typeof at === 'number' && Number.isSafeInteger(at));
  return at - (at % day) + day;
}

function verifyLedger(f: Gateway, totals: Totals) {
  const ledger = f.db.raw
    .prepare(
      "SELECT COUNT(DISTINCT m.seller) AS sellers, COUNT(DISTINCT m.batch_id) AS batches, COUNT(*) AS lines, SUM(m.approved) AS approved, SUM(m.cost) AS spending, SUM(m.input) AS input, SUM(m.output) AS output, SUM(m.cached_input) AS cached, COUNT(m.cached_input) AS measured FROM managed_calls m JOIN credit_ledger l ON l.ref=m.id AND l.owner=m.owner AND l.kind='capture' AND l.amount=m.cost WHERE m.resolved IS NOT NULL",
    )
    .get();
  assert.deepEqual(
    { ...ledger },
    {
      sellers: 1,
      batches: 10,
      lines: 1000,
      ...totals,
    },
  );

  const row = f.db.raw
    .prepare(
      "SELECT count(DISTINCT owner) AS owners, count(DISTINCT key_id) AS keys, count(*) AS total, sum(status='ok') AS ok, sum(status='cancelled') AS stopped FROM requests",
    )
    .get();
  assert.deepEqual(
    { ...row },
    { owners: 100, keys: 100, total: 1000, ok: 980, stopped: 20 },
  );
}

function timings(f: Gateway, totals: Totals) {
  const counts = f.db.raw
    .prepare(
      "SELECT count(*) AS rows, sum(t.outcome='ok') AS ok, sum(t.outcome='cancelled') AS stopped, count(t.first_output) AS begun, count(m.cached_input) AS cacheReports, sum(m.cached_input) AS cached FROM inference_timings t JOIN requests r ON r.id=t.id AND r.status=t.outcome JOIN managed_calls m ON m.id=t.id AND m.cached_input IS r.cached_input AND t.cached IS CASE WHEN t.outcome='ok' THEN m.cached_input END WHERE t.finalized=1 AND t.streamed=1",
    )
    .get();
  assert.deepEqual(
    { ...counts },
    {
      rows: 1000,
      ok: 980,
      stopped: 20,
      begun: 1000,
      cacheReports: totals.measured,
      cached: totals.cached,
    },
  );
}

export async function analyticsFor(
  t: TestContext,
  f: Gateway,
  seller: string,
  accounts: string[],
) {
  const receiver = await journey(t);
  const env = Object.assign(receiver.enable(f.env), {
    INFERENCE_METRICS: '1',
    ANALYTICS_ACCOUNTS: JSON.stringify(accounts),
    ANALYTICS_MODELS: '["managed/first"]',
    ANALYTICS_SUPPLY: JSON.stringify([
      {
        seller,
        label: 'seller-01',
        provider: 'provider-22',
        buyer: 'buyer-16',
      },
    ]),
  });
  async function verify(totals: Totals) {
    verifyLedger(f, totals);
    timings(f, totals);
    receiver.lose(true);
    await receiver.cron(f.env);
    const lost = receiver.facts().filter((row) => row.name === EVENT.EXTERNAL);
    assert.equal(lost.length, 64);
    receiver.lose(false);
    await receiver.cron(f.env);
    await receiver.cron(f.env);
    const facts = receiver.facts().filter((row) => row.name === EVENT.EXTERNAL);
    assert.equal(facts.length, 980);
    assert.equal(new Set(facts.map((row) => row.owner)).size, 100);
    const sent = f.db.raw
      .prepare(
        "SELECT d.operation, d.person owner, r.started+r.latency occurred FROM product_deliveries d JOIN product_members m ON m.person=d.person JOIN requests r ON r.owner=m.owner AND r.id=d.source WHERE r.status='ok' AND d.name=? AND d.sent IS NOT NULL",
      )
      .all(EVENT.EXTERNAL);
    const sources = new Map(sent.map((row) => [row.operation, row]));
    const replayed = new Set(lost.map((row) => row.operation));
    assert.equal(sources.size, 980);
    for (const fact of facts) {
      const source = sources.get(fact.operation);
      assert.ok(source);
      assert.equal(source.owner, fact.owner);
      assert.equal(source.occurred, fact.occurred);
      assert.equal(fact.replays, replayed.has(fact.operation) ? 1 : 0);
      sources.delete(fact.operation);
    }
    assert.equal(sources.size, 0);
    t.mock.timers.tick(day);
    const gateway = await gatewayTotals(f.db, Date.now(), 7, env);
    const days = [...new Set(sent.map(through))].sort((a, b) => a - b);
    const counts = days.map(
      (end) => sent.filter((row) => through(row) === end).length,
    );
    if (process.env.GYBLOS_LAB_SCALE_VALIDATOR !== '1')
      assert.deepEqual(counts, [400, 580]);
    for (const end of days) {
      const rows = sent.filter((row) => through(row) === end);
      const people = new Set(rows.map((row) => row.owner)).size;
      const { health } = await gatewayTotals(f.db, end, 7, env);
      const analytics = await readDashboard(
        { ...receiver.source, REPORTS_ENABLED: '1' },
        'reader-42',
        end,
      );
      assert.ok(analytics && health);
      if (people < 10) {
        assert.equal(health.volume, null);
        assert.equal(analytics.delivery, null);
        continue;
      }
      assert.equal(health.volume?.total, rows.length);
      assert.equal(health.volume.people, people);
      assert.equal(health.volume.staged, rows.length);
      assert.equal(health.volume.acknowledged, rows.length);
      assert.equal(analytics.delivery?.total, rows.length);
      assert.equal(
        analytics.delivery.duplicates,
        lost.filter((row) => through(row) === end).length,
      );
      assert.equal(analytics.delivery.fingerprint, health.volume.fingerprint);
    }
    assert.deepEqual(
      gateway.routes.map((row) => ({ ...row })),
      [
        {
          provider: 'managed',
          accounts: 100,
          requests: 1000,
          successes: 980,
          cancelled: 20,
          interrupted: 0,
          errors: 0,
          models: 1,
          sellers: 1,
        },
      ],
    );
    assert.deepEqual(
      { ...gateway.money },
      {
        payers: 100,
        orders: 100,
        credited: 149_500_000,
        consumed: totals.spending,
        available: 149_500_000 - totals.spending,
        held: 0,
      },
    );
    assert.equal(gateway.economics?.mismatch, false);
    assert.deepEqual(gateway.economics.groups.map((row) => row.label).sort(), [
      'buyer-16',
      'managed/first',
      'provider-22',
      'seller-01',
    ]);
    for (const row of gateway.economics.groups) {
      assert.equal(row.accounts, 100);
      assert.equal(row.calls, 1000);
      assert.equal(row.revenue, totals.spending);
      assert.equal(row.approved, totals.approved);
      assert.equal(row.spread, totals.spending - totals.approved);
    }
    t.diagnostic(
      [
        facts.length + ' completed deliveries',
        counts.join(' + ') + ' by UTC day',
        lost.length + ' deduplicated on replay',
        gateway.money?.consumed + ' micro-USD captured',
        gateway.money?.held + ' held',
      ].join(', '),
    );
  }
  return { verify, prime: () => receiver.cron(f.env) };
}
