import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { devnetClient } from './support/desktop-network';
import { budget, policy, reply, token } from './support/desktop-paid-chat';

void test('a confirmed paid listing whose live quote is free is answered free and leaves no reservation', async () => {
  const choice = {
    owner: policy.payer,
    nodeId: 'a'.repeat(64),
    modelId: policy.model,
    variant: null,
    quantization: null,
    contextTokens: 4096,
    inputAtomicPerMtok: '100',
    outputAtomicPerMtok: '200',
    expiresAt: Date.now() + 10000,
  };
  const ledger = budget();
  const client = devnetClient(ledger, async (_url, options) => {
    if (options?.method !== 'POST')
      return Response.json({
        ...policy,
        depositAtomic: '750000',
        lifetimeMs: 900000,
      });
    const { [BUYER_API.PAYMENT_FIELD]: _payment, ...free } = reply();
    return Response.json({
      ...free,
      [BUYER_API.EXECUTION_FIELD]: OFFER_PRICING_KINDS.FREE,
    });
  });
  try {
    await client.connect('http://127.0.0.1:8090/v1/chat/completions', token);
    await client.authorize('100');
    const result = await client.send(
      'listing-free',
      'Hello',
      undefined,
      choice,
    );
    assert.equal(result.text, 'Hello from the model');
    assert.equal(result.summary.blocked, false);
    assert.equal(result.summary.spentAtomic, '0');
    assert.equal(result.summary.records.at(-1)?.free, true);
    assert.equal(result.summary.records.at(-1)?.selectedModel, undefined);
    await client.send('listing-free-again', 'Hello again', undefined, choice);
    assert.equal((await ledger.summary()).blocked, false);
  } finally {
    await client.close();
  }
});
