import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import type { BatchDepositPayload } from '@x402/svm';

export function crashProfile(setting: string | undefined) {
  assert.ok(
    setting === undefined || setting === 'all',
    'Set GYBLOS_LAB_CRASH_VALIDATOR to all or leave it unset',
  );
  const all = setting === 'all';
  return { all, validator: (cut: string) => all || cut === 'after send' };
}

export function crashOpeningProof(opening: BatchDepositPayload) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        opening.voucher?.channelId,
        opening.deposit.amount,
        opening.deposit.transaction,
      ]),
    )
    .digest();
}
