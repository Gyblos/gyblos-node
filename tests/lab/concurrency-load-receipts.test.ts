import assert from 'node:assert/strict';
import test from 'node:test';

import { NODE_ERROR_CODES, type NodeErrorCode } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';

import { receiptsAfter } from '../support/concurrency-load/stored-receipts';

void test('receipts are read again only when the seller was writing them', async () => {
  const pace = { tries: 2, waitMs: 1 };
  const failing = (code: NodeErrorCode, failures: number) => {
    let reads = 0;
    return async () => {
      if (reads++ < failures) throw new NodeError(code);
      return [];
    };
  };
  const { RECEIPT_STORAGE_UNAVAILABLE, RECEIPT_STORAGE_FULL } =
    NODE_ERROR_CODES;
  assert.deepEqual(
    await receiptsAfter(failing(RECEIPT_STORAGE_UNAVAILABLE, 1), 0, pace),
    [],
  );
  await assert.rejects(
    receiptsAfter(failing(RECEIPT_STORAGE_UNAVAILABLE, 9), 0, pace),
    { code: RECEIPT_STORAGE_UNAVAILABLE },
  );
  await assert.rejects(
    receiptsAfter(failing(RECEIPT_STORAGE_FULL, 1), 0, pace),
    { code: RECEIPT_STORAGE_FULL },
  );
});
