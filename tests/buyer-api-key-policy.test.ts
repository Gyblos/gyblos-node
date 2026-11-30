import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { HTTP_STATUS } from '@gyblos/config';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { MODEL_IDS } from '@gyblos/protocol/constants';

void test('a stale or missing policy cannot create an API key', async (t) => {
  const scope = {
    network: 'synthetic-network',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  const host = await startFreeBuyerHttp(
    async () => assert.fail('unexpected inference'),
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
  t.after(async () => {
    await host.close();
    await keys.close();
  });
  const owner = { authorization: 'Bearer synthetic-owner-key' };
  const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers: owner,
  });
  const policy = parseBuyerApiPolicy(await status.json());
  const url = new URL(BUYER_API_KEYS.PATH, host.url);
  for (const ifMatch of ['"stale"', policy.policyId, undefined]) {
    const refused = await fetch(url, {
      method: 'POST',
      headers: {
        ...owner,
        'content-type': 'application/json',
        ...(ifMatch !== undefined && { 'if-match': ifMatch }),
      },
      body: JSON.stringify({
        action: 'create',
        name: 'Coding tools',
        limitAtomic: '60',
      }),
    });
    assert.equal(refused.status, HTTP_STATUS.badRequest);
    await refused.body?.cancel();
  }
  const listed = await fetch(url, { headers: owner });
  assert.deepEqual(
    parseBuyerApiKeysReply(await listed.json()).snapshot.keys,
    [],
  );
});
