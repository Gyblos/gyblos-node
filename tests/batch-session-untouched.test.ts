import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { untouchedChannel } from '@gyblos/payments-upto/batch-session';

const { OPEN, SEALED, CLOSING, DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;
const account = (status: number, settled: bigint) => ({
  status,
  settlement: { settled },
});

void test('only an open channel with nothing settled keeps the buyer reuse window after an answer', () => {
  assert.equal(untouchedChannel(account(OPEN, 0n)), true);
  assert.equal(untouchedChannel(account(OPEN, 5n)), false);
  for (const status of [SEALED, CLOSING, DISTRIBUTED])
    assert.equal(untouchedChannel(account(status, 0n)), false, String(status));
  assert.equal(untouchedChannel(undefined), false);
});
