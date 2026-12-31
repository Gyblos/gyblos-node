import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  campaignCache,
  checkCharges,
  pricedUsage,
  scaleTotals,
} from './gateway-scale-usage';

void test('promotional verification rejects matching totals posted to the other grant', () => {
  const charges = [
    { account: 1, cost: 117 },
    { account: 2, cost: 125 },
  ];
  const claims = [
    { github_user_id: 2, grant_id: 'second' },
    { github_user_id: 1, grant_id: 'first' },
  ];
  const rows = [
    { grant_id: 'first', actual_usd_micros: 117 },
    { grant_id: 'second', actual_usd_micros: 125 },
  ];
  checkCharges(charges, claims, rows);
  assert.throws(() => checkCharges([charges[0]!, charges[0]!], claims, rows));
  assert.throws(() =>
    checkCharges(charges, claims, [
      { grant_id: 'first', actual_usd_micros: 125 },
      { grant_id: 'second', actual_usd_micros: 117 },
    ]),
  );
});

void test('the independent scale ledger rounds each stream, retaining measurements across signed cancellations', () => {
  const first = pricedUsage({ input: 31, output: 8, cached: 13 }, false);
  const stopped = pricedUsage({ input: 31, output: 8, cached: 0 }, true);
  assert.equal(stopped.cached, 0);
  assert.deepEqual(scaleTotals([first, stopped], true), scaleTotals([stopped]));
  assert.equal(first.cost, 8);
  assert.equal(first.approved, 7);
  assert.deepEqual(scaleTotals([first, stopped], false), scaleTotals([first]));
  assert.deepEqual(scaleTotals([first, stopped]), {
    input: 62,
    output: 16,
    cached: 13,
    measured: 2,
    spending: 16,
    approved: 14,
  });
});

void test('a real zero read counts as coverage and an omitted subset stays unknown', () => {
  const known = pricedUsage({ input: 7, output: 2, cached: 0 }, false);
  const missing = pricedUsage({ input: 7, output: 2, cached: null }, false);
  assert.equal(scaleTotals([known, missing]).measured, 1);
  assert.equal(scaleTotals([missing]).measured, 0);
  assert.equal(scaleTotals([missing]).cached, null);
  assert.equal(scaleTotals([known, missing]).cached, 0);
  assert.throws(() => pricedUsage({ input: 7, output: 2, cached: 8 }, false));
  assert.throws(() => pricedUsage({ input: 7, output: 0, cached: null }, true));
});

void test('campaign key totals preserve absent readings and count explicit zeros in coverage', () => {
  const missing = { input: 115, output: 3 };
  const zero = { input: 31, output: 1, cachedInputTokens: 0 };
  const hit = { input: 43, output: 3, cachedInputTokens: 23 };
  assert.deepEqual(campaignCache([missing]), {
    cachedInputTokens: null,
    cacheReportedRequests: 0,
    cacheReportedInputTokens: null,
  });
  assert.deepEqual(campaignCache([missing, zero]), {
    cachedInputTokens: 0,
    cacheReportedRequests: 1,
    cacheReportedInputTokens: 31,
  });
  assert.deepEqual(campaignCache([missing, zero, hit]), {
    cachedInputTokens: 23,
    cacheReportedRequests: 2,
    cacheReportedInputTokens: 74,
  });
});
