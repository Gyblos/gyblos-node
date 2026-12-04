import assert from 'node:assert/strict';
import { test } from 'node:test';

import { crewUsageTotals } from '@gyblos/desktop/crew-usage';

void test('crew usage totals include retired key spending', () => {
  const totals = crewUsageTotals({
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
    },
  });
  assert.equal(totals.totalSpentAtomic, '1000');
  assert.equal(totals.retiredCount, 2);
  assert.equal(totals.retiredSpentAtomic, '700');
});

void test('crew usage totals with no retired keys stay exact', () => {
  const totals = crewUsageTotals({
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
