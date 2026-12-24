import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReport } from './metrics';
import {
  ALPHA,
  SCENARIO_NOW,
  scenarioInputs,
  SELLER_ONE,
  weekAt,
} from './synthetic-scenario';

void test('the report covers the complete ISO weeks before now', () => {
  const report = buildReport(scenarioInputs());
  assert.equal(report.reportWeek, weekAt(9));
  assert.equal(report.weeks.length, 10);
  assert.equal(report.weeks[0]!.week, weekAt(0));
  assert.equal(report.weeks[9]!.week, weekAt(9));
  assert.ok(weekAt(10) <= SCENARIO_NOW);
});

void test('weekly new accounts, nodes and paying wallets count first activity only', () => {
  const weeks = buildReport(scenarioInputs()).weeks;
  assert.deepEqual(
    weeks.map((row) => row.newAccounts),
    [1, 1, 0, 0, 0, 0, 1, 0, 0, 0],
  );
  assert.deepEqual(
    weeks.map((row) => row.newNodes),
    [1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(
    weeks.map((row) => row.newPayingWallets),
    [0, 0, 0, 1, 0, 0, 0, 1, 2, 1],
  );
});

void test('weekly active accounts, nodes and independent sellers', () => {
  const weeks = buildReport(scenarioInputs()).weeks;
  assert.deepEqual(
    weeks.map((row) => row.activeAccounts),
    [1, 2, 2, 0, 1, 0, 1, 1, 1, 0],
  );
  assert.deepEqual(
    weeks.map((row) => row.activeNodes),
    [1, 2, 2, 1, 2, 1, 1, 1, 1, 1],
  );
  assert.deepEqual(
    weeks.map((row) => row.activeSellers),
    [1, 1, 2, 1, 2, 1, 1, 1, 2, 1],
  );
});

void test('the milestone counts apply the windows and exclude test activity', () => {
  const { milestones } = buildReport(scenarioInputs());
  assert.deepEqual(milestones.developers, { accounts: 3, nodes: 3 });
  assert.equal(milestones.payingWallets, 5);
  assert.deepEqual(milestones.weeklyUsers, { accounts: 1, nodes: 1 });
  assert.equal(milestones.independentSellers, 1);
});

void test('cohorts follow each first-use week and stop at the report week', () => {
  const report = buildReport(scenarioInputs());
  assert.deepEqual(
    report.accountCohorts.map((row) => [row.cohort, row.size]),
    [
      [weekAt(0), 1],
      [weekAt(1), 1],
      [weekAt(6), 1],
    ],
  );
  assert.deepEqual(
    report.accountCohorts[0]!.retained.slice(0, 4),
    [1, 1, 1, 0],
  );
  assert.deepEqual(
    report.accountCohorts[1]!.retained.slice(0, 4),
    [1, 1, 0, 1],
  );
  assert.deepEqual(
    report.accountCohorts[2]!.retained.slice(0, 4),
    [1, 1, 1, 0],
  );

  assert.deepEqual(report.nodeCohorts[0]!.retained.slice(0, 4), [1, 1, 1, 0]);
  assert.deepEqual(report.nodeCohorts[1]!.retained.slice(0, 4), [1, 0, 0, 1]);
  const gamma = report.nodeCohorts[2]!;
  assert.equal(gamma.cohort, weekAt(2));
  assert.deepEqual(gamma.retained.slice(0, 8), [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(gamma.retained[8], null);
});

void test('coverage counts show how many active accounts and nodes have a current link', () => {
  const { coverage } = buildReport(scenarioInputs());
  assert.deepEqual(coverage, {
    activeNodes: 3,
    nodesWithLink: 2,
    accounts: 3,
    accountsWithLink: 2,
  });
});

void test('an input with no activity produces empty weeks and zero milestones', () => {
  const report = buildReport({
    now: SCENARIO_NOW,
    receipts: [],
    freeUses: [],
    grantees: [],
    links: [],
    claims: [],
    exclusions: {
      nodes: new Set(),
      wallets: new Set(),
      accounts: new Set(),
      logins: new Set(),
    },
    listed: [],
    paid: [],
    references: [],
  });
  assert.deepEqual(report.weeks, []);
  assert.deepEqual(report.accountCohorts, []);
  assert.deepEqual(report.milestones, {
    developers: { accounts: 0, nodes: 0 },
    payingWallets: 0,
    weeklyUsers: { accounts: 0, nodes: 0 },
    independentSellers: 0,
  });
});

void test('a report with more unit-weeks than call arguments still counts every unit', () => {
  const units = 130_000;
  const receipts = Array.from({ length: units }, (_, index) => ({
    buyerNodeId: index.toString(16).padStart(64, '0'),
    sellerNodeId: SELLER_ONE,
    payer: null,
    paid: false,
    week: weekAt(0),
    receipts: 1,
  }));
  const report = buildReport({
    now: SCENARIO_NOW,
    receipts,
    freeUses: [],
    grantees: [],
    links: [],
    claims: [],
    exclusions: {
      nodes: new Set(),
      wallets: new Set(),
      accounts: new Set(),
      logins: new Set(),
    },
    listed: [],
    paid: [],
    references: [],
  });
  assert.equal(report.weeks[0]!.newNodes, units);
  assert.equal(report.milestones.developers.nodes, units);
});

void test('a seller whose verified claim names an excluded GitHub login is not counted', () => {
  const receipts = [weekAt(8), weekAt(9)].map((week) => ({
    buyerNodeId: ALPHA,
    sellerNodeId: SELLER_ONE,
    payer: null,
    paid: false,
    week,
    receipts: 1,
  }));
  const exclusions = {
    nodes: new Set<string>(),
    wallets: new Set<string>(),
    accounts: new Set<string>(),
    logins: new Set<string>(),
  };
  const inputs = {
    now: SCENARIO_NOW,
    receipts,
    freeUses: [],
    grantees: [],
    links: [],
    claims: [],
    exclusions,
    listed: [],
    paid: [],
    references: [],
  };
  assert.equal(buildReport(inputs).milestones.independentSellers, 1);
  const excluded = buildReport({
    ...inputs,
    claims: [{ nodeId: SELLER_ONE, login: 'synthetic-excluded' }],
    exclusions: { ...exclusions, logins: new Set(['synthetic-excluded']) },
  });
  assert.equal(excluded.milestones.independentSellers, 0);
});

void test('claimed nodes and other nodes linked to the grantee never count as paying buyers, even before first use', () => {
  const scenario = scenarioInputs();
  const node = scenario.paid[0]!.buyerNodeId;
  for (const direct of [true, false]) {
    const report = buildReport({
      ...scenario,
      freeUses: [],
      links: direct ? [] : [{ node, account: '123' }],
      grantees: [{ node: direct ? node : ALPHA, account: '123' }],
      receipts: scenario.receipts.filter((row) => row.buyerNodeId === node),
    });
    assert.equal(report.milestones.payingWallets, 0);
    assert.ok(
      report.prices.every(
        (row) => row.paidBuyers === 0 && row.paidMedian === null,
      ),
    );
    assert.equal(report.coverage.activeNodes, 1);
  }
});
