import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';

void test('the managed request reference survives restart alongside the native question without entering key summaries', async () => {
  let state: string | undefined;
  const settings = {
    scope: {
      network: 'synthetic',
      payer: '1'.repeat(32),
      mint: '2'.repeat(32),
    },
    files: {
      read: async () => state,
      write: async (next: string) => {
        state = next;
      },
    },
  };
  const keys = await createBuyerApiKeys(settings);
  const key = await keys.create('synthetic', '300');
  const managedRequestId = randomUUID();
  const quote = {
    maxAtomic: '100',
    requestId: 'native-question',
    sellerNodeId: 'a'.repeat(64),
    requestDigest: 'b'.repeat(64),
    managedRequestId,
  };
  const first = keys.operation(key.id);
  await first.reserve(quote);
  await first.bindExecution(quote.requestId, 'c'.repeat(64));
  const duplicate = keys.operation(key.id);
  await assert.rejects(
    duplicate.reserve({ ...quote, requestId: 'another-question' }),
  );
  first.abandon();
  duplicate.abandon();
  await keys.close();
  const recovered = await createBuyerApiKeys(settings);
  const pending = recovered.reviewable();
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.managedRequestId, managedRequestId);
  assert.equal(pending[0]?.requestId, quote.requestId);
  assert.equal(pending[0]?.executionDigest, 'c'.repeat(64));
  const snapshot = await recovered.snapshot();
  assert.ok(!JSON.stringify(snapshot).includes(managedRequestId));
  assert.equal(snapshot.keys[0]?.reservedAtomic, '100');
  await recovered.close();
  assert.ok(state);
  state = state.replace(managedRequestId, 'invalid');
  await assert.rejects(createBuyerApiKeys(settings), /BUYER_KEY_NEEDS_REVIEW/);
});
