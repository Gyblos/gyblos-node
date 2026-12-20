import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';

void test('a block-mode paid answer marks its first text and last text in the request timing', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  const quote = await f.offers.quote(1);
  const timer = createRequestTimer();
  timer.mark('winner');
  timer.mark('dispatch');
  const value = await runWithRequestTimer(timer, () =>
    f.buyer.execute(quote, f.offers.input, undefined, async () => {}),
  );
  assert.equal(value.text, BLOCK_TEXT);
  const timing = timer.seal('STEP_OK');
  assert.ok(timing);
  const phases = timing.steps.map((step) => step.phase);
  assert.ok(phases.includes('first-byte'), JSON.stringify(timing));
  assert.ok(phases.includes('generation'), JSON.stringify(timing));
  assert.ok(phases.includes('close'), JSON.stringify(timing));
  assert.ok(timing.firstTextMs !== undefined, JSON.stringify(timing));
});
