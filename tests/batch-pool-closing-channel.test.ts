import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { poolReal } from './support/pool-invariant-model';
import { sellerOf } from './support/pool-observation';
import {
  closeStep,
  executeStep,
  observationStep,
  repeatStep,
} from './support/pool-steps';

void test('a channel that is closing takes no new question and closes once the chain confirms it', async (t) => {
  const { real, close } = await poolReal();
  t.after(close);
  await observationStep(real, 0, false);
  assert.equal(await executeStep(real, new Set(), 0, 10), 'admitted');
  assert.equal(await closeStep(real, 0), 'waiting');
  assert.equal(await repeatStep(real, 0), `refused:${SESSION_CODES.CLOSED}`);
  const [row] = await real.pool.list();
  assert.equal(row?.requestId, null);
  assert.equal(row?.uncertain, false);
  await observationStep(real, 0, true);
  assert.equal(await closeStep(real, 0), 'closed');
  assert.equal(await real.pool.resolve(sellerOf(real, 0)), true);
});
