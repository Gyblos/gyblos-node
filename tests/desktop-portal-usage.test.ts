import assert from 'node:assert/strict';
import { test } from 'node:test';

import { portalUsageTotals } from '@gyblos/desktop/portal-usage';

void test('portal usage totals include retired key spending', () => {
  const totals = portalUsageTotals({
    keys: [
      {
        id: 'k1',
        spentAtomic: '300',
        limitAtomic: '1000',
        revoked: false,
        name: 'Ana',
      },
    ],
    retired: {
      count: 2,
      spentAtomic: '700',
      limitAtomic: '2000',
      settledAtomic: '0',
      approvedAtomic: '0',
      tokensIn: 2100,
      tokensOut: 640,
    },
  });
  assert.equal(totals.totalSpentAtomic, '1000');
  assert.equal(totals.retiredCount, 2);
  assert.equal(totals.retiredSpentAtomic, '700');
  assert.equal(totals.retiredTokensIn, 2100);
  assert.equal(totals.retiredTokensOut, 640);
});

void test('portal usage totals with no retired keys stay exact', () => {
  const totals = portalUsageTotals({
    keys: [
      {
        id: 'k1',
        spentAtomic: '300',
        limitAtomic: '1000',
        revoked: false,
        name: 'Ana',
      },
    ],
    retired: {
      count: 0,
      spentAtomic: '0',
      limitAtomic: '0',
      settledAtomic: '0',
      approvedAtomic: '0',
    },
  });
  assert.equal(totals.totalSpentAtomic, '300');
  assert.equal(totals.retiredCount, 0);
});
