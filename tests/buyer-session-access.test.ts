import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { executeBuyerFree } from '@gyblos/buyer/free-execution';
import {
  startFreeBuyerHttp,
  type BuyerSessionAccess,
} from '@gyblos/buyer/free-http';
import { DEVNET, DEVNET_USDC, HTTP_STATUS } from '@gyblos/config';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { freeSellerFixture } from './support/free-seller';

const token = 'synthetic-owner-token';
const settings = {
  selection: {
    modelId: MODEL_IDS.QWEN3_0_6B,
    variant: null,
    quantization: null,
  },
  maxTokens: 5,
  parallel: 1,
};
const scope = {
  network: DEVNET,
  mint: DEVNET_USDC,
  payer: '11111111111111111111111111111111',
};
const headers = {
  authorization: 'Bearer ' + token,
  'content-type': 'application/json',
};
const body = JSON.stringify({
  model: settings.selection.modelId,
  messages: [{ role: 'user', content: 'hi' }],
  max_tokens: 5,
  stream: true,
});

void test('session loss denies owner and delegated keys before inference or key management but permits owner reconciliation', async (t) => {
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  const key = await keys.create('synthetic key', '100');
  let signedIn = true;
  let reconciled = 0;
  const host = await startFreeBuyerHttp(async () => assert.fail(), settings, {
    port: 0,
    token,
    apiKeys: keys,
    desktopPolicy: { ...scope, maxAtomic: '100' },
    reconcilePool: async () => {
      reconciled++;
    },
    sessionAccess: {
      valid: () => true,
      check: async () => signedIn,
      watch: () => () => {},
    },
  });
  t.after(async () => {
    await host.close();
    await keys.close();
  });
  signedIn = false;
  const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers,
  });
  assert.equal(status.status, HTTP_STATUS.ok);
  const { policyId } = await status.json();
  for (const secret of [token, key.secret]) {
    const response = await fetch(host.url, {
      method: 'POST',
      headers: { ...headers, authorization: 'Bearer ' + secret },
      body,
    });
    assert.equal(response.status, HTTP_STATUS.unauthorized);
  }
  const listing = await fetch(new URL(BUYER_API_KEYS.PATH, host.url), {
    headers,
  });
  assert.equal(listing.status, HTTP_STATUS.unauthorized);
  const recover = (secret: string) =>
    fetch(new URL(BUYER_API.RECONCILE_POOL_PATH, host.url), {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + secret,
        'if-match': '"' + policyId + '"',
      },
    });
  assert.equal((await recover(key.secret)).status, HTTP_STATUS.unauthorized);
  assert.equal((await recover(token)).status, HTTP_STATUS.noContent);
  assert.equal(reconciled, 1);
});

void test('logout cancels queued work while a dispatched free stream can finish and release its session watcher', async (t) => {
  const { quote } = await (await freeSellerFixture()).request();
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  const waiting = batchDeferred<void>();
  const pending = new Map<AbortController, () => boolean>();
  let runs = 0;
  const sessionAccess: BuyerSessionAccess = {
    check: async () => true,
    valid: () => true,
    watch(controller, dispatched) {
      pending.set(controller, dispatched);
      if (pending.size === 2) waiting.resolve();
      return () => pending.delete(controller);
    },
  };
  const host = await startFreeBuyerHttp(async () => assert.fail(), settings, {
    token,
    port: 0,
    sessionAccess,
    stream: (input, signal, delta, model) =>
      executeBuyerFree(
        input,
        {
          select: async () => ({ nodeId: quote.offer.nodeId, quote }),
          execute: async (_winner, _req, _signal, onDelta, send) => {
            runs++;
            send?.({ route: 'unknown', relayUrl: null });
            started.resolve();
            await release.promise;
            await onDelta?.('ok');
            return {
              text: 'ok',
              usage: { inputTokens: 1, outputTokens: 1 },
              finishReason: 'stop',
            };
          },
        },
        signal,
        delta,
        model,
      ),
  });
  t.after(async () => {
    release.resolve();
    await host.close();
  });
  const chat = () => fetch(host.url, { method: 'POST', headers, body });
  const first = chat().catch(() => undefined);
  await started.promise;
  assert.deepEqual(
    Array.from(pending.values(), (sent) => sent()),
    [true],
  );
  const second = chat();
  await waiting.promise;
  for (const [controller, sent] of pending)
    if (!sent())
      controller.abort(new FreeBuyerError(FREE_BUYER_CODES.CANCELLED));
  assert.equal((await second).ok, false);
  release.resolve();
  const response = await first;
  assert.ok(response?.ok);
  await response.text();
  assert.equal(runs, 1);
  assert.equal(pending.size, 0);
});

void test('the next slot rechecks the local session before dispatch, even when the poll has not fired', async (t) => {
  const started = batchDeferred<void>();
  const waiting = batchDeferred<void>();
  const release = batchDeferred<void>();
  let runs = 0;
  let checks = 0;
  const host = await startFreeBuyerHttp(
    async () => {
      runs++;
      started.resolve();
      await release.promise;
      return {
        text: 'ok',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
      };
    },
    settings,
    {
      token,
      port: 0,
      sessionAccess: {
        valid: () => true,
        check: async () => ++checks <= 3,
        watch: () => {
          if (runs) waiting.resolve();
          return () => {};
        },
      },
    },
  );
  t.after(async () => {
    release.resolve();
    await host.close();
  });
  const chat = () =>
    fetch(host.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...JSON.parse(body), stream: false }),
    });
  const first = chat();
  await started.promise;
  const second = chat();
  await waiting.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  release.resolve();
  assert.ok((await first).ok);
  assert.equal((await second).ok, false);
  assert.equal(runs, 1);
  assert.equal(checks, 4);
});

void test('a sign-out during command upload prevents issuing a new API key', async (t) => {
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  let checked = false;
  const host = await startFreeBuyerHttp(async () => assert.fail(), settings, {
    port: 0,
    token,
    apiKeys: keys,
    desktopPolicy: { ...scope, maxAtomic: '100' },
    sessionAccess: {
      valid: () => true,
      check: async () => {
        const allowed = !checked;
        checked = true;
        return allowed;
      },
      watch: () => () => {},
    },
  });
  t.after(async () => {
    await host.close();
    await keys.close();
  });
  const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers,
  });
  const { policyId } = await status.json();
  checked = false;
  const response = await fetch(new URL(BUYER_API_KEYS.PATH, host.url), {
    method: 'POST',
    headers: { ...headers, 'if-match': JSON.stringify(policyId) },
    body: JSON.stringify({
      action: 'create',
      name: 'synthetic key',
      limitAtomic: '100',
    }),
  });
  assert.equal(response.status, HTTP_STATUS.unauthorized);
  assert.equal((await keys.snapshot()).keys.length, 0);
});

void test('logout during chat upload blocks an immediate slot before inference', async (t) => {
  let runs = 0;
  let signedIn = true;
  const host = await startFreeBuyerHttp(
    async () => {
      runs++;
      return {
        text: 'ok',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
      };
    },
    settings,
    {
      token,
      port: 0,
      sessionAccess: {
        valid: () => true,
        check: async () => signedIn,
        watch: () => {
          signedIn = false;
          return () => {};
        },
      },
    },
  );
  t.after(host.close);
  const response = await fetch(host.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...JSON.parse(body), stream: false }),
  });
  assert.equal(runs, 0);
  assert.equal(response.ok, false);
});

void test('welcome spends only on the selected node and never falls through to wallet execution', async () => {
  const { executeWelcome } = await import('@gyblos/buyer/welcome-execution');
  const { welcomeFixture } = await import('./support/welcome-spending');
  const { buyer } = await import('./support/free-credits-fixture');
  const { request, serve, peer, calls } = await welcomeFixture();
  const { offer } = request.quote;
  const grant = request.credit!.grant;
  const signal = new AbortController().signal;
  const service = serve();
  const route = {
    signal,
    modelId: offer.selection.modelId,
    nodeId: offer.nodeId,
    input: {
      messages: request.input.messages,
      maxTokens: request.input.maxTokens,
    },
    sign: buyer.signer,
    balance: async () => ({ grant, valueUsdMicros: 1000 }),
    select: async () => ({ nodeId: offer.nodeId, quote: request.quote }),
    execute: async (_winner: unknown, body: typeof request) => {
      const response = await service.respond(body, peer, signal);
      assert.ok(response.result);
      return response.result;
    },
    beforeExecute: () => {},
    turn: async () => false,
  };
  await assert.rejects(() => executeWelcome({ ...route, nodeId: peer }));
  await assert.rejects(() =>
    executeWelcome({
      ...route,
      balance: async () => ({ grant, valueUsdMicros: 0 }),
    }),
  );
  await assert.rejects(() =>
    executeWelcome({
      ...route,
      balance: async () => ({ grant, valueUsdMicros: 999 }),
    }),
  );
  assert.deepEqual(calls, []);

  const keys = await createBuyerApiKeys({
    scope: { network: offer.network, mint: offer.mint, payer: '2'.repeat(32) },
    files: { read: async () => undefined, write: async () => {} },
  });
  const key = await keys.create('synthetic', '5000');
  const permission = keys.operation(key.id);
  const answer = await executeWelcome({ ...route, permission });
  assert.equal(permission.maximum(), '0');
  assert.equal(answer.text, 'answer');
  assert.equal(calls.filter((path) => path === 'generate').length, 1);
});

void test('an Auto budget after Claim keeps ordinary models free-only and pins promotional spending', async () => {
  const { welcomeBudget } = await import('@gyblos/buyer/welcome-execution');
  const { WELCOME_NODES } = await import('@gyblos/config/desktop-login');
  const access = { required: async () => true };
  const request = { ...settings, maxAtomic: '123' };
  await assert.rejects(() =>
    welcomeBudget(request, { required: async () => false }, true),
  );
  const ordinary = await welcomeBudget(request, access);
  assert.equal(ordinary.request.maxAtomic, '0');
  assert.equal(ordinary.credit, false);
  const promo = await welcomeBudget(
    {
      ...request,
      selection: { ...settings.selection, modelId: WELCOME_NODES[0].id },
    },
    access,
  );
  assert.equal(promo.credit, true);
  assert.equal(
    (await welcomeBudget(request, { required: async () => false })).request
      .maxAtomic,
    '123',
  );
});
