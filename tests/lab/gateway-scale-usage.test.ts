import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pricedUsage, scaleTotals } from './gateway-scale-usage';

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
