import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { GATEWAY_ROUTES } from '@gyblos/buyer/gateway-constants';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { canonicalJson } from '@gyblos/protocol';
import {
  BUYER_KEY_SELF,
  parseBuyerKeySelfRead,
} from '@gyblos/protocol/buyer-key-self';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';
import vector from '@gyblos/protocol/vectors/buyer-key-self-v1.json' with { type: 'json' };

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};

void test('buyer key self-read golden vectors fix the exact wire documents', () => {
  for (const entry of vector.vectors) {
    const parsed = parseBuyerKeySelfRead(entry.response);
    assert.deepEqual(parsed, entry.response);
    assert.equal(canonicalJson(parsed), entry.canonicalJson);
  }
  for (const invalid of vector.invalid)
    assert.throws(() => parseBuyerKeySelfRead(invalid));
});

void test('GET /v1/key returns only the caller key usage with cache-control no-store', async () => {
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
  const key = await keys.create('Coding tools', '100');
  const operation = keys.operation(key.id);
  await operation.reserve({
    maxAtomic: '20',
    requestId: 'synthetic-request',
    requestDigest: 'a'.repeat(64),
    sellerNodeId: 'b'.repeat(64),
  });
  const host = await startFreeBuyerHttp(
    async () => ({
      text: 'unused',
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: ENGINE_DONE_REASONS.STOP,
    }),
    {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: null,
      },
      maxTokens: 128,
    },
    { port: 0, token: 'synthetic-owner-key', apiKeys: keys },
  );
  try {
    const response = await fetch(new URL(BUYER_KEY_SELF.PATH, host.url), {
      headers: { authorization: 'Bearer ' + key.secret },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = parseBuyerKeySelfRead(await response.json());
    assert.deepEqual(body, {
      name: 'Coding tools',
      limitAtomic: '100',
      spentAtomic: '0',
      reservedAtomic: '20',
      remainingAtomic: '80',
      network: scope.network,
      mint: scope.mint,
      paused: false,
    });
    assert.equal('payer' in body, false);
    assert.equal('id' in body, false);
    const browser = await fetch(new URL(BUYER_KEY_SELF.PATH, host.url), {
      headers: {
        authorization: 'Bearer ' + key.secret,
        origin: 'https://evil.example',
      },
    });
    assert.equal(browser.status, 400);
    const owner = await fetch(new URL(BUYER_KEY_SELF.PATH, host.url), {
      headers: { authorization: 'Bearer synthetic-owner-key' },
    });
    assert.equal(owner.status, 403);
  } finally {
    await host.close();
  }
});

void test('the gateway allowlist includes the key self-read as a free keyed route', () => {
  assert.ok(
    GATEWAY_ROUTES.some(
      (route) =>
        route.method === 'GET' &&
        route.path === BUYER_KEY_SELF.PATH &&
        !route.inference,
    ),
  );
});
