import { RECEIPT_UPLOADER } from '@gyblos/config';
import { RECEIPT_UPLOAD } from '@gyblos/protocol/receipt-upload';
import { RECEIPT_V3 } from '@gyblos/protocol/receipt-v3';

import { RECEIPT_UPLOAD as STORAGE } from './constants';
import type { LocalReceiptStore } from './receipt-store';
import type { ReceiptUploadCursor } from './receipt-upload-types';

interface UploadWindow {
  options: { store: Pick<LocalReceiptStore, 'listPending'> };
  fetcher: typeof fetch;
  baseUrl: string;
  signal: AbortSignal;
  refused: ReadonlySet<string>;
}

async function acceptsSplitReceipts(context: UploadWindow) {
  try {
    const response = await context.fetcher(
      context.baseUrl + RECEIPT_UPLOADER.healthPath,
      {
        method: 'HEAD',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.any([
          context.signal,
          AbortSignal.timeout(RECEIPT_UPLOADER.requestMs),
        ]),
      },
    );
    await response.body?.cancel();
    return (
      response.ok &&
      response.headers.get(RECEIPT_V3.collectorHeader) ===
        String(RECEIPT_V3.version)
    );
  } catch {
    return false;
  }
}

const split = (cursor: ReceiptUploadCursor) =>
  cursor.receipt.seller.record.version === RECEIPT_V3.version;

export async function receiptUploadWindow(context: UploadWindow) {
  const { store } = context.options;
  const limit = RECEIPT_UPLOAD.maxItems;
  async function page(legacyOnly: boolean) {
    const cursors = await store.listPending(
      limit + context.refused.size,
      context.signal,
      legacyOnly,
    );
    return cursors
      .filter(
        (cursor) =>
          !context.refused.has(cursor.fingerprint) &&
          (!legacyOnly || !split(cursor)),
      )
      .slice(0, limit);
  }
  const pending = await page(false);
  if (!pending.some(split)) return { pending, limit };
  if (!(await acceptsSplitReceipts(context)))
    return { pending: await page(true), limit };
  const bounded = Math.floor(
    RECEIPT_UPLOAD.maxBytes / STORAGE.reservedSplitEntryBytes,
  );
  return { pending: pending.slice(0, bounded), limit: bounded };
}
