import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { batchRequest } from '@gyblos/gateway/merchant-batch';
import {
  merchantBatchBytes,
  merchantLineBytes,
} from '@gyblos/protocol/payment-session';
import vector from '@gyblos/protocol/vectors/merchant-batch-v1.json' with { type: 'json' };

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}
void test('merchant line v1 binds the original decimal chat and complete offer before batch approval', () => {
  const { offer, purchase, manifest, sessionRequest } = vector;
  const line = manifest.lines[0];
  assert.ok(line);
  assert.equal(digest(merchantLineBytes(offer, purchase)), line.requestDigest);
  assert.equal(
    digest(merchantBatchBytes(manifest)),
    sessionRequest.requestDigest,
  );
  assert.deepEqual(batchRequest(manifest), sessionRequest);
  assert.notEqual(
    digest(
      merchantLineBytes(offer, {
        ...purchase,
        chat: { ...purchase.chat, temperature: 0.5 },
      }),
    ),
    line.requestDigest,
  );
  assert.notEqual(
    digest(merchantLineBytes({ ...offer, capacity: 1 }, purchase)),
    line.requestDigest,
  );
});
