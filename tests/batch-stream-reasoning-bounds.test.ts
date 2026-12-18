import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchChannelResponse } from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  createBatchStreamVerifier,
} from '@gyblos/protocol/batch-stream';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchStreamFixture } from './support/batch-stream-fixture';

const KIB = 1024;

void test('terminal text and reasoning count UTF-8 bytes against the joint bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const wide = 'é'.repeat(64 * KIB);
  const fits = await batchChannelResponse(f.request, {
    value: { ...f.value, text: wide, reasoning: wide },
    bill: f.bill,
  });
  assert.ok(fits.result && 'value' in fits.result);
  await assert.rejects(
    batchChannelResponse(f.request, {
      value: { ...f.value, text: wide, reasoning: `${wide}a` },
      bill: f.bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('a reasoning event counts UTF-8 bytes against the per-event bound', async () => {
  const f = await batchStreamFixture(REASONING_LEVELS.HIGH);
  const verifier = await createBatchStreamVerifier(f.request);
  await assert.rejects(
    verifier.accept({
      ...f.header,
      sequence: 0,
      type: BATCH_STREAM.events.REASONING,
      text: 'é'.repeat(BATCH_STREAM.deltaBytes / 2 + 1),
    }),
    { code: SESSION_CODES.INVALID },
  );
});
