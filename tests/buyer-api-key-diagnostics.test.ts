// Synthetic owner key and in-memory key journal: no wallet, chat execution or external request.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_HTTP_DIAGNOSTICS } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};

async function startKeyHost(records: DiagnosticRecord[]) {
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
  return startFreeBuyerHttp(
    async () => {
      throw new Error('Synthetic key reads never run chat.');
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
      diagnostics: (record) => {
        records.push(record);
      },
    },
  );
}

void test('a successful owner key status read is not logged as a refused admission', async () => {
  const records: DiagnosticRecord[] = [];
  const host = await startKeyHost(records);
  try {
    const response = await fetch(new URL(BUYER_API_KEYS.PATH, host.url), {
      headers: { authorization: 'Bearer synthetic-owner-key' },
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      records.filter(
        (record) => record.code === BUYER_HTTP_DIAGNOSTICS.codes.REFUSED,
      ),
      [],
    );
  } finally {
    await host.close();
  }
});

void test('an unauthenticated key status read is still logged as a refused admission', async () => {
  const records: DiagnosticRecord[] = [];
  const host = await startKeyHost(records);
  try {
    const response = await fetch(new URL(BUYER_API_KEYS.PATH, host.url), {
      headers: { authorization: 'Bearer synthetic-wrong-key' },
    });
    assert.equal(response.status, 401);
    await response.arrayBuffer();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      records.filter(
        (record) => record.code === BUYER_HTTP_DIAGNOSTICS.codes.REFUSED,
      ).length,
      1,
    );
  } finally {
    await host.close();
  }
});
