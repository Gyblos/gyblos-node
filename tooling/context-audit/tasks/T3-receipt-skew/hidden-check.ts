import assert from 'node:assert/strict';
import test from 'node:test';

import { plausibleReceipt } from '@gyblos/metrics-collector/ingest';

const SENT_AT = 1_700_000_000_000;
const MINUTE = 60_000;

function entry(receivedAt: number) {
  return {
    receipt: {
      seller: {
        record: {
          timing: { receivedAt },
          usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: null },
          amountAtomic: '10',
          feeAtomic: '0',
        },
      },
    },
  } as unknown as Parameters<typeof plausibleReceipt>[0];
}

void test('receipts beyond the documented clock tolerance are refused', () => {
  assert.equal(plausibleReceipt(entry(SENT_AT + 30 * MINUTE), SENT_AT), true);
  assert.equal(plausibleReceipt(entry(SENT_AT + 120 * MINUTE), SENT_AT), false);
});
