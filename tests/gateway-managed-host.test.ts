import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { reserveApiKey } from '@gyblos/buyer/api-key-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { approvedPayment } from '@gyblos/buyer/paid-stop';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { createControlQuote } from '@gyblos/core/control-quotes';
import * as host from '@gyblos/gateway/host';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';

import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import { controlFixture } from './support/control-fixture';
import { asMap } from './support/gateway';

const seller = 'a'.repeat(64);
const price = { inputAtomicPerMtok: '104000', outputAtomicPerMtok: '208000' };
const model = 'synthetic';
const route = '/v1/gyblos/managed-chat';
function ask() {
  return {
    requestId: randomUUID(),
    seller,
    maxAtomic: '100',
    prices: price,
    chat: {
      model,
      messages: [{ role: 'user', content: 'private-synthetic-canary' }],
      max_tokens: 8,
    },
  };
}
function options() {
  return {
    GATEWAY_ACCOUNT: 'managed-' + seller,
    GATEWAY_TOKEN: randomBytes(32).toString('hex'),
    GATEWAY_ORIGIN: 'https://gateway.example',
    GATEWAY_MANAGED_BUYER_PORT: '4031',
    GATEWAY_MANAGED_BUYER_KEY: 'gyb_' + randomBytes(32).toString('base64url'),
    GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
  };
}
function binding(request = ask()) {
  return {
    'gyblos-managed-seller': request.seller,
    'gyblos-managed-model': request.chat.model,
    'gyblos-managed-max-atomic': request.maxAtomic,
    'gyblos-managed-input-per-mtok': request.prices.inputAtomicPerMtok,
    'gyblos-managed-output-per-mtok': request.prices.outputAtomicPerMtok,
    'x-request-id': request.requestId,
  };
}
async function fixture(
  t: TestContext,
  pinnedNodeId: string | undefined = seller,
  devnet = false,
) {
  const scope = {
    network: devnet ? DEVNET : MAINNET,
    mint: devnet ? DEVNET_USDC : MAINNET_USDC,
    payer: '1'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  t.after(() => keys.close());
  const key = await keys.create('synthetic', '200');
  const source = await controlFixture(false);
  const quote = await createControlQuote(
    {
      ...source.request,
      params: { ...source.request.params, maxAtomic: '100' },
    },
    source.context,
    source.ownerSigner,
  );
  const selection = { modelId: model, variant: null, quantization: null };
  const changed: Partial<InferenceOfferV2> = {};
  const accepted: string[] = [];
  const limits: string[] = [];
  const run: Parameters<typeof startFreeBuyerHttp>[0] = async (
    _input,
    signal,
    _emit,
    _route,
    permission,
  ) => {
    assert.ok(permission);
    limits.push(permission.ceiling('9999'));
    await reserveApiKey(
      permission,
      {
        ...quote,
        offer: {
          ...quote.offer,
          selection,
          prices: price,
          nodeId: seller,
          network: MAINNET,
          mint: MAINNET_USDC,
          ...changed,
        },
      },
      signal,
    );
    accepted.push(permission.keyId);
    return {
      text: 'synthetic response',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: { inputTokens: 3, outputTokens: 2 },
      execution: OFFER_PRICING_KINDS.PAID,
      payment: approvedPayment('100', {
        approvedAtomic: '1',
        cumulativeAtomic: String(accepted.length),
        depositAtomic: '1000',
      }),
    };
  };
  const settings = {
    selection,
    maxTokens: 64,
    paidAnswers: true,
    pinnedNodeId,
  };
  const server = await startFreeBuyerHttp(run, settings, {
    port: 0,
    token: OPERATOR_TOKEN,
    apiKeys: keys,
    desktopPolicy: {
      ...scope,
      maxAtomic: '500',
      depositAtomic: '1000',
      lifetimeMs: 600000,
    },
    stream: async (input, signal, emit, routed, permission) => {
      const result = await run(input, signal, undefined, routed, permission);
      await emit(result.text);
      return result;
    },
  });
  t.after(() => server.close());
  const settingsHost = {
    ...options(),
    GATEWAY_MANAGED_BUYER_PORT: new URL(server.url).port,
    GATEWAY_MANAGED_BUYER_KEY: key.secret,
  };
  const url = new URL(route, server.url);
  const headers = { authorization: 'Bearer ' + key.secret, ...binding() };
  return { settingsHost, url, headers, changed, keys, key, accepted, limits };
}
void test('managed preflight and execution both require the same paid pinned buyer and delegated key', async (t) => {
  const { url, headers, keys, accepted } = await fixture(t);
  const preflight = await fetch(url, { headers });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('x-request-id'), headers['x-request-id']);
  assert.equal(preflight.headers.get('gyblos-managed-seller'), seller);
  const tag = preflight.headers.get('etag');
  assert.ok(tag);
  const free = await keys.create('free', '0');
  for (const invalid of [
    { authorization: 'Bearer ' + OPERATOR_TOKEN },
    { authorization: 'Bearer ' + free.secret },
    { 'gyblos-managed-seller': 'b'.repeat(64) },
    { 'gyblos-managed-max-atomic': '0' },
    { 'gyblos-managed-output-per-mtok': '-1' },
    { 'x-request-id': 'other' },
    { origin: 'https://other.example' },
  ])
    assert.ok(!(await fetch(url, { headers: { ...headers, ...invalid } })).ok);
  const submit = (patch: Record<string, string>) =>
    fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'if-match': tag,
        'content-type': 'application/json',
        ...patch,
      },
      body: JSON.stringify(ask().chat),
    });
  assert.ok(!(await submit({ 'if-match': '"other"' })).ok);
  assert.ok(!(await submit({ 'gyblos-managed-seller': 'b'.repeat(64) })).ok);
  assert.deepEqual(accepted, []);
  assert.equal((await submit({})).status, 200);
});

void test('managed preflight rejects the wrong network or an unpinned buyer', async (t) => {
  for (const f of [await fixture(t, seller, true), await fixture(t, '')]) {
    assert.ok(!(await fetch(f.url, { headers: f.headers })).ok);
    assert.deepEqual(f.accepted, []);
  }
});

void test('the connector correlates JSON and streams with real local delegated-key reservations', async (t) => {
  const f = await fixture(t);
  const service = host.managedBuyer(f.settingsHost);
  const signal = new AbortController().signal;
  const json = await service.run('chat', ask(), signal);
  assert.equal(json.status, 200);
  const reply = await asMap(json);
  assert.equal(reply.gyblos_execution, 'paid');
  assert.ok(reply.gyblos_payment);
  const request = ask();
  const stream = await service.run(
    'chat',
    { ...request, chat: { ...request.chat, stream: true } },
    signal,
  );
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type') ?? '', /^text\/event-stream/);
  const text = await stream.text();
  assert.match(text, /synthetic response/);
  assert.match(text, /gyblos_payment/);
  assert.match(text, /\[DONE\]/);
  assert.deepEqual(f.accepted, [f.key.id, f.key.id]);
  assert.deepEqual(f.limits, ['100', '100']);
  assert.equal((await f.keys.snapshot()).keys[0]?.approvedAtomic, '2');
});

void test('the managed buyer refuses drift in the quote before dispatching or reserving funds', async (t) => {
  const f = await fixture(t);
  const service = host.managedBuyer(f.settingsHost);
  for (const changed of [
    { network: DEVNET, mint: DEVNET_USDC },
    { maxAtomic: '101' },
    { maxAtomic: '0' },
    { nodeId: 'b'.repeat(64) },
    { selection: { modelId: 'wrong', variant: null, quantization: null } },
    { prices: { ...price, inputAtomicPerMtok: '103999' } },
    { prices: { ...price, outputAtomicPerMtok: '208001' } },
  ]) {
    Object.assign(f.changed, changed);
    const response = await service.run(
      'chat',
      ask(),
      new AbortController().signal,
    );
    assert.ok(!response.ok);
    assert.match(await response.text(), /"gyblos_never_sent":true/);
    for (const key of Object.keys(f.changed))
      Reflect.deleteProperty(f.changed, key);
  }
  assert.deepEqual(f.accepted, []);
  const state = (await f.keys.snapshot()).keys[0];
  assert.equal(state?.spentAtomic, '0');
  assert.equal(state?.reservedAtomic, '0');
});

void test('invalid bridge commands and routing overrides cannot reach the local buyer', async () => {
  let calls = 0;
  const service = host.managedBuyer(options(), async () => {
    calls++;
    throw Error('never called');
  });
  const input = ask();
  const signal = new AbortController().signal;
  for (const invalid of [
    { requestId: 'invalid' },
    { seller: 'b'.repeat(64) },
    { url: 'https://other.example' },
    { maxAtomic: '0' },
    { maxAtomic: 99 },
    { prices: { ...price, inputAtomicPerMtok: -1 } },
    { chat: { ...input.chat, model: 'other' } },
    { chat: { ...input.chat, gyblos_seller_choice: {} } },
  ]) {
    const refusal = await service.run('chat', { ...input, ...invalid }, signal);
    assert.ok(!refusal.ok);
    assert.match(await refusal.text(), /"gyblos_never_sent":true/);
  }
  for (const command of ['start', 'poll', 'trial', 'claim', 'models'] as const)
    assert.ok(!(await service.run(command, input, signal)).ok);
  assert.equal(calls, 0);
});
void test('managed configuration requires one seller and separates buyer and bridge authority', () => {
  const config = options();
  for (const bad of [
    { GATEWAY_ACCOUNT: '7' },
    { GATEWAY_ACCOUNT: 'managed-wrong' },
    { GATEWAY_MANAGED_BUYER_PORT: '0' },
    { GATEWAY_MANAGED_BUYER_PORT: '1234/path' },
    { GATEWAY_MANAGED_BUYER_PORT: '65536' },
    { GATEWAY_MANAGED_BUYER_KEY: OPERATOR_TOKEN },
    { GATEWAY_TOKEN: config.GATEWAY_MANAGED_BUYER_KEY },
    { GATEWAY_FREE_NODES: '[]' },
    { GATEWAY_WELCOME: '1' },
    { GATEWAY_MANAGED_MODELS: '[]' },
    { GATEWAY_MANAGED_MODELS: '["openai/other"]' },
    { GATEWAY_MANAGED_MODELS: '["synthetic","synthetic"]' },
  ])
    assert.throws(
      () => host.managedBuyer({ ...config, ...bad }),
      /configuration_error/,
    );
});
void test('no prompt is sent to a legacy endpoint and a lost reply never causes a resend or unsent proof', async () => {
  const config = options();
  const req = ask();
  const calls: Request[] = [];
  const signal = new AbortController().signal;
  const legacy = host.managedBuyer(config, async (request) => {
    calls.push(request);
    return new Response(null, { status: 204 });
  });
  const declined = await legacy.run('chat', req, signal);
  assert.ok(!declined.ok);
  assert.match(await declined.text(), /"gyblos_never_sent":true/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body, null);
  const lost = host.managedBuyer(config, async (request) => {
    calls.push(request);
    if (request.method === 'GET')
      return new Response(null, {
        status: 204,
        headers: { ...binding(req), etag: '"' + randomUUID() + '"' },
      });
    throw Error('private-response-canary');
  });
  const res = await lost.run('chat', req, signal);
  assert.ok(!res.ok);
  assert.doesNotMatch(await res.text(), /canary|gyblos_never_sent/);
  assert.deepEqual(
    calls.map((request) => request.method),
    ['GET', 'GET', 'POST'],
  );
  for (const request of calls) {
    assert.equal(request.url, 'http://127.0.0.1:4031' + route);
    assert.equal(request.redirect, 'error');
    assert.equal(
      request.headers.get('authorization'),
      'Bearer ' + config.GATEWAY_MANAGED_BUYER_KEY,
    );
    assert.equal(request.headers.get('x-request-id'), req.requestId);
    assert.ok(
      !JSON.stringify(Array.from(request.headers)).includes(
        config.GATEWAY_TOKEN,
      ),
    );
  }
  assert.deepEqual(await calls.at(-1)?.json(), req.chat);
});

void test('the connector only relays explicit refusal evidence from a matching managed response', async () => {
  const req = ask();
  async function refusal(match: boolean, error: unknown) {
    const service = host.managedBuyer(options(), async (request) => {
      const headers = binding(req);
      if (request.method === 'GET')
        return new Response(null, {
          status: 204,
          headers: { ...headers, etag: '"' + randomUUID() + '"' },
        });
      return Response.json(
        { error },
        {
          status: 503,
          headers: match
            ? headers
            : { ...headers, 'x-request-id': randomUUID() },
        },
      );
    });
    const result = await service.run('chat', req, new AbortController().signal);
    assert.ok(!result.ok);
    const body = await result.text();
    assert.doesNotMatch(body, /private-response-canary/);
    return body;
  }
  const proof = { message: 'private-response-canary', gyblos_never_sent: true };
  assert.match(await refusal(true, proof), /gyblos_never_sent/);
  assert.match(
    await refusal(true, {
      ...proof,
      gyblos_never_sent: false,
      gyblos_uncharged: true,
    }),
    /gyblos_uncharged/,
  );
  assert.doesNotMatch(await refusal(false, proof), /gyblos_never_sent/);
  assert.doesNotMatch(
    await refusal(true, { ...proof, gyblos_payment: {} }),
    /gyblos_never_sent/,
  );
  assert.doesNotMatch(
    await refusal(true, { gyblos_never_sent: 'true' }),
    /gyblos_never_sent/,
  );
});
