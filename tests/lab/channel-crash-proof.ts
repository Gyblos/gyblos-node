import { createHash } from 'node:crypto';

import type { BatchDepositPayload } from '@x402/svm';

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
