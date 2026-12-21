import assert from 'node:assert/strict';
import test from 'node:test';

import { isoWeekLabel, weekStartOf } from './weeks';

void test('an ISO week starts on Monday at 00:00 UTC', () => {
  assert.equal(
    new Date(weekStartOf(Date.UTC(2026, 11, 23, 15, 30))).toISOString(),
    '2026-12-21T00:00:00.000Z',
  );
  assert.equal(
    new Date(weekStartOf(Date.UTC(2026, 11, 21))).toISOString(),
    '2026-12-21T00:00:00.000Z',
  );
  assert.equal(
    new Date(weekStartOf(0)).toISOString(),
    '1969-12-29T00:00:00.000Z',
  );
});

void test('an ISO week label uses the ISO week-numbering year', () => {
  assert.equal(isoWeekLabel(Date.UTC(2026, 11, 21)), '2026-W52');
  assert.equal(isoWeekLabel(Date.UTC(2027, 0, 1)), '2026-W53');
  assert.equal(isoWeekLabel(Date.UTC(2027, 0, 4)), '2027-W01');
});
