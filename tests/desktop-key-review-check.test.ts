import assert from 'node:assert/strict';
import test from 'node:test';

import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import { USDC_API_ACTION } from '@gyblos/desktop/usdc-api-model';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

void test('checking key payments runs the buyer payment review before refreshing status', async () => {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  const policy: BuyerApiPolicy = {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '1000',
    ...scope,
  };
  const reviewed: BuyerApiPolicy[] = [];
  let failReview = false;
  const contents = {};
  const frame = {};
  const host = createUsdcApiHandlers(
    {
      policy: () => policy,
      reconcileReviewedPool: async (expected) => {
        reviewed.push(expected);
        if (failReview) throw new Error('Synthetic unconfirmed payment');
      },
      manageApiKeys: async () => ({
        snapshot: await keys.snapshot(),
        created: undefined,
        url: 'http://127.0.0.1:8000/v1',
        model: policy.model,
      }),
    },
    { contents, mainFrame: () => frame, destroyed: () => false },
    () => {},
  );
  const event = { sender: contents, senderFrame: frame };
  try {
    const checked = await host.run(event, [
      { action: USDC_API_ACTION.CHECK_PAYMENTS, policyId: policy.policyId },
    ]);
    assert.deepEqual(reviewed, [policy]);
    assert.equal(checked.error, null);
    assert.equal(checked.snapshot?.blocked, false);
    failReview = true;
    const pending = await host.run(event, [
      { action: USDC_API_ACTION.CHECK_PAYMENTS, policyId: policy.policyId },
    ]);
    assert.equal(reviewed.length, 2);
    assert.equal(pending.error, null);
    assert.ok(pending.snapshot);
    const stale = await host.run(event, [
      {
        action: USDC_API_ACTION.CHECK_PAYMENTS,
        policyId: '00000000-0000-4000-8000-000000000002',
      },
    ]);
    assert.ok(stale.error);
    assert.equal(reviewed.length, 2);
  } finally {
    host.close();
    await keys.close();
  }
});
