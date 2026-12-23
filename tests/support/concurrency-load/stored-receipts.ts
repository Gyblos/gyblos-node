import { setTimeout as delay } from 'node:timers/promises';

import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import type { StoredReceipt } from '@gyblos/node/receipts';

import { completedUsage } from './report';

const writing = (error: unknown) =>
  error instanceof NodeError &&
  error.code === NODE_ERROR_CODES.RECEIPT_STORAGE_UNAVAILABLE;

export async function receiptsAfter(
  read: () => Promise<StoredReceipt[]>,
  count: number,
  { tries, waitMs }: { tries: number; waitMs: number },
) {
  for (let waited = 0; ; waited++) {
    await delay(waitMs);
    const last = waited >= tries;
    const stored = await read().catch((error: unknown) => {
      if (last || !writing(error)) throw error;
      return null;
    });
    if (stored && (last || completedUsage(stored).length >= count))
      return stored;
  }
}
