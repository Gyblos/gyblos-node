import assert from 'node:assert/strict';
import test from 'node:test';

import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';

const VISIBLE_AFTER_MS = 250;

void test('a deposit the chain shows shortly after OPEN is seen within the first short poll', async (t) => {
  const polls: number[] = [];
  const f = await batchPrepareFixture(async () => {
    polls.push(performance.now());
    return performance.now() - polls[0]! < VISIBLE_AFTER_MS
      ? OPENING_STATUS.UNKNOWN
      : OPENING_STATUS.PRESENT;
  });
  t.after(f.close);
  assert.equal(
    (await f.buyer.execute(await f.offers.quote(1), f.offers.input)).text,
    'ok!',
  );
  const seenMs = Math.round(polls.at(-1)! - polls[0]!);
  t.diagnostic(JSON.stringify({ polls: polls.length, seenMs }));
  assert.equal(polls.length, 2);
  assert.ok(seenMs < 1_000, `first successful poll after ${seenMs} ms`);
});
