import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHAT_ROUTES } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { announced, routesFor } from './support/catalog-routes-fixtures';

const SCOPE = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const OWNER = 'synthetic-owner-key';
const PAID = { free: false, inputAtomicPerMtok: '5', outputAtomicPerMtok: '5' };
const CATALOG = [
  announced('qwen3', { variant: '0.6b' }),
  announced(MODEL_IDS.QWEN3_0_6B, PAID),
  announced('llama', PAID),
];
const DUAL = [
  announced('qwen3', { variant: '0.6b' }),
  announced('qwen3', { variant: '0.6b', ...PAID }),
];

async function serve(paidAuto: boolean, models = CATALOG) {
  const routes = await routesFor(models, 128, true);
  let state: string | undefined;
  const keys = await createBuyerApiKeys({
    scope: SCOPE,
    files: {
      read: async () => state,
      write: async (text) => {
        state = text;
      },
    },
  });
  const free = await keys.create('Free tool', '0');
  const paid = await keys.create('Paid tool', '100');
  const seen: ({ freeOnly?: boolean } | undefined)[] = [];
  const host = await startFreeBuyerHttp(
    async (_payload, _signal, _delta, model) => {
      seen.push(model);
      throw new Error('synthetic executor reached');
    },
    {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: null,
      },
      maxTokens: 128,
      catalogRoutes: { routes: async () => routes },
      ...(paidAuto && { paidAuto: true }),
    },
    {
      port: 0,
      token: OWNER,
      desktopPolicy: { ...SCOPE, maxAtomic: '60' },
      apiKeys: keys,
    },
  );
  return { host, free, paid, seen };
}

async function listed(base: string, secret: string): Promise<string[]> {
  const response = await fetch(new URL(CHAT_ROUTES.models, base), {
    headers: { authorization: 'Bearer ' + secret },
  });
  assert.equal(response.status, 200);
  const body: { data: { id: string }[] } = await response.json();
  return body.data.map((entry) => entry.id).sort();
}

async function ask(base: string, secret: string, model: string) {
  return fetch(base, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + secret,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'synthetic' }],
      max_tokens: 16,
    }),
  });
}

void test('a key whose limit is 0 lists only the models it can get free', async () => {
  const f = await serve(true);
  try {
    assert.deepEqual(await listed(f.host.url, f.free.secret), ['qwen3:0.6b']);
  } finally {
    await f.host.close();
  }
});

void test('a paid key and the owner list every paid-only model with Paid Auto on', async () => {
  const f = await serve(true);
  try {
    const expected = ['llama', 'qwen3-0.6b', 'qwen3:0.6b'];
    assert.deepEqual(await listed(f.host.url, f.paid.secret), expected);
    assert.deepEqual(await listed(f.host.url, OWNER), expected);
  } finally {
    await f.host.close();
  }
});

void test('a free key that names a paid-only model is refused as an unknown model, and nothing runs', async () => {
  const f = await serve(true);
  try {
    const refused = await ask(f.host.url, f.free.secret, 'qwen3-0.6b');
    assert.equal(refused.status, 404);
    assert.equal(f.seen.length, 0);
    const offered = await ask(f.host.url, f.free.secret, 'qwen3:0.6b');
    assert.notEqual(offered.status, 404);
  } finally {
    await f.host.close();
  }
});

void test('a paid key reaches a paid-only model, because Paid Auto may pay for any model', async () => {
  const f = await serve(true);
  try {
    const offered = await ask(f.host.url, f.paid.secret, 'llama');
    assert.notEqual(offered.status, 404);
    assert.equal(f.seen.length, 1);
    assert.notEqual(f.seen[0]?.freeOnly, true);
  } finally {
    await f.host.close();
  }
});

void test('with Paid Auto off, paid keys and the owner list no paid-only models', async () => {
  const f = await serve(false);
  try {
    assert.deepEqual(await listed(f.host.url, f.paid.secret), ['qwen3:0.6b']);
    assert.deepEqual(await listed(f.host.url, OWNER), ['qwen3:0.6b']);
  } finally {
    await f.host.close();
  }
});

void test('a key whose limit is 0 is routed free-only on a route that also has a paid offer', async () => {
  const f = await serve(true, DUAL);
  try {
    assert.notEqual(
      (await ask(f.host.url, f.free.secret, 'qwen3:0.6b')).status,
      404,
    );
    assert.equal(f.seen[0]?.freeOnly, true);
    await ask(f.host.url, f.paid.secret, 'qwen3:0.6b');
    assert.notEqual(f.seen[1]?.freeOnly, true);
  } finally {
    await f.host.close();
  }
});
