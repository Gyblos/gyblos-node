import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  DeclinedExpiredQuote,
  ExpiredFundedQuoteError,
} from '@gyblos/node/batch-buyer';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { SessionSnapshot } from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { failure } from './support/ending-price';

interface Claim {
  text?: string;
  snapshot?: Partial<SessionSnapshot> | 'none';
}

async function refusedAsExpired(
  t: { after(run: () => Promise<void>): void },
  claim: Claim,
) {
  const f = await batchPrepareFixture();
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  f.intercept(async (...args) => {
    const [{ method }] = args;
    if (method === BATCH_METHODS.EXECUTE) {
      if (claim.text) await args[3]?.(claim.text, BATCH_STREAM.events.DELTA);
      throw new BatchChannelError(PAID_EXECUTION_CODES.EXPIRED);
    }
    if (method === BATCH_METHODS.SNAPSHOT && claim.snapshot === 'none')
      throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
    const result = await f.service.exchange(...args);
    return method === BATCH_METHODS.SNAPSHOT && 'snapshot' in result
      ? { snapshot: Object.assign({}, result.snapshot, claim.snapshot) }
      : result;
  });
  const error = await failure(
    f.buyer.execute(
      await f.offers.quote(2),
      f.offers.input,
      undefined,
      async () => {},
    ),
  );
  return { f, error };
}

for (const [claim, value] of Object.entries({
  'has already shown text': { text: 'ok' },
  'still holds the amount of a question': { snapshot: { reservedAtomic: '1' } },
  'counts another total': { snapshot: { cumulativeAtomic: '41' } },
  'does not say what the channel holds': { snapshot: 'none' },
} satisfies Record<string, Claim>))
  void test(`a seller that says that the price ended and ${claim} does not get the question again`, async (t) => {
    const { f, error } = await refusedAsExpired(t, value);
    assert.equal(error instanceof ExpiredFundedQuoteError, false);
    assert.equal(error instanceof DeclinedExpiredQuote, false);
    assert.equal(classifyPaidError(error)?.neverSent, false);
    assert.notEqual(f.rig.buyer.snapshot().reservedAtomic, '0');
    assert.deepEqual(f.rig.calls, ['deposit']);
  });

void test('a seller that says that the price ended and holds nothing lets the buyer ask for a new price', async (t) => {
  const { f, error } = await refusedAsExpired(t, {});
  assert.ok(error instanceof DeclinedExpiredQuote);
  assert.equal(classifyPaidError(error)?.neverSent, false);
  assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
});
