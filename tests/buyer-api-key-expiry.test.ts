import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  parseBuyerApiKeyCommand,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const body = JSON.stringify({
  model: MODEL_IDS.QWEN3_0_6B,
  messages: [{ role: 'user', content: 'synthetic' }],
  max_tokens: 128,
});

function storage() {
  let saved: string | undefined;
  return {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
}
const quote = (amount: string) => ({
  maxAtomic: amount,
  requestId: 'synthetic-request',
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
});

void test('an expiring key keeps its instant across restart, refuses new reservations when expired and finishes an admitted request', async () => {
  let now = 1_800_000_000_000;
  const files = storage();
  const keys = await createBuyerApiKeys({
    files,
    scope,
    now: () => now,
  });
  const created = await keys.create('Expiring tools', '100', now + 1000);
  assert.equal((await keys.snapshot()).keys[0]?.expiresAt, now + 1000);
  await keys.close();
  const restored = await createBuyerApiKeys({
    files,
    scope,
    now: () => now,
  });
  assert.equal((await restored.snapshot()).keys[0]?.expiresAt, now + 1000);
  const admitted = restored.operation(created.id);
  const waiting = restored.operation(created.id);
  await admitted.reserve(quote('60'));
  now += 2000;
  await admitted.complete('40', BUYER_KEY_CHARGE.APPROVED);
  assert.equal((await restored.snapshot()).keys[0]?.spentAtomic, '40');
  await assert.rejects(
    waiting.reserve(quote('1')),
    new RegExp(BUYER_KEY_CODES.EXPIRED),
  );
  assert.throws(
    () => restored.operation(created.id),
    new RegExp(BUYER_KEY_CODES.EXPIRED),
  );
  assert.equal(restored.authenticate(created.secret), created.id);
  assert.equal((await restored.snapshot()).keys[0]?.reservedAtomic, '0');
  await restored.close();
});

void test('key expiry commands are canonical epoch milliseconds or invalid', () => {
  for (const expiresAt of [0, -1, 0.5, Number.NaN, Infinity, '1'])
    assert.throws(() =>
      parseBuyerApiKeyCommand({
        action: BUYER_KEY_ACTION.CREATE,
        name: 'Synthetic',
        limitAtomic: '100',
        expiresAt,
      }),
    );
  assert.deepEqual(
    parseBuyerApiKeyCommand({
      action: BUYER_KEY_ACTION.CREATE,
      name: 'Synthetic',
      limitAtomic: '100',
      expiresAt: 1_800_000_000_000,
    }),
    {
      action: BUYER_KEY_ACTION.CREATE,
      name: 'Synthetic',
      limitAtomic: '100',
      expiresAt: 1_800_000_000_000,
    },
  );
});

void test('an expired delegated key is refused before dispatch with BUYER_KEY_EXPIRED', async () => {
  let state: string | undefined;
  const keys = await createBuyerApiKeys({
    scope,
    files: {
      read: async () => state,
      write: async (text) => {
        state = text;
      },
    },
  });
  let calls = 0;
  const host = await startFreeBuyerHttp(
    async (_input, _signal, _delta, _model, permission) => {
      await permission?.reserve({
        maxAtomic: '60',
        requestId: 'synthetic',
        requestDigest: 'a'.repeat(64),
        sellerNodeId: 'b'.repeat(64),
      });
      calls++;
      return {
        text: 'synthetic answer',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
        payment: {
          verdict: SESSION_VERDICTS.APPROVED,
          maxAtomic: '60',
          expectedAtomic: '60',
          chargedAtomic: null,
          sellerAtomic: null,
          feeAtomic: null,
          refundedAtomic: null,
          recorded: true,
          session: {
            approvedAtomic: '60',
            cumulativeAtomic: '60',
            depositAtomic: '100',
          },
        },
      };
    },
    {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: null,
      },
      maxTokens: 128,
    },
    {
      port: 0,
      token: 'synthetic-owner-key',
      desktopPolicy: { ...scope, maxAtomic: '60' },
      apiKeys: keys,
    },
  );
  try {
    const owner = { authorization: 'Bearer synthetic-owner-key' };
    const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
      headers: owner,
    });
    const policy = parseBuyerApiPolicy(await status.json());
    const createdResponse = await fetch(
      new URL(BUYER_API_KEYS.PATH, host.url),
      {
        method: 'POST',
        headers: {
          ...owner,
          'content-type': 'application/json',
          'if-match': '"' + policy.policyId + '"',
        },
        body: JSON.stringify({
          action: 'create',
          name: 'Expired tools',
          limitAtomic: '100',
          expiresAt: 1,
        }),
      },
    );
    assert.equal(createdResponse.status, 200);
    const created = parseBuyerApiKeysReply(await createdResponse.json());
    assert.equal(created.snapshot.keys[0]?.expiresAt, 1);
    assert.ok(created.created);
    const response = await fetch(host.url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + created.created.secret,
        'content-type': 'application/json',
      },
      body,
    });
    assert.equal(response.status, 403);
    const failure: unknown = await response.json();
    assert.ok(failure && typeof failure === 'object' && 'error' in failure);
    const error = failure.error;
    assert.ok(error && typeof error === 'object' && 'code' in error);
    assert.equal(error.code, BUYER_KEY_CODES.EXPIRED);
    assert.equal(calls, 0);
  } finally {
    await host.close();
  }
});
