import assert from 'node:assert/strict';
import test from 'node:test';

import {
  allowedModels,
  parseAccounts,
  parseFreeNodes,
  safeChat,
  selectModel,
} from '@gyblos/gateway/contract';
import {
  openSecret,
  providerRequest,
  sealSecret,
} from '@gyblos/gateway/providers';
import { StreamMeter } from '@gyblos/gateway/usage';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

const nodeId = 'a'.repeat(64);
const free = {
  id: 'test-model',
  node: nodeId,
  quantization: 'Q4_K_M',
  variant: null,
};
const published = {
  nodeId,
  models: [
    {
      modelId: free.id,
      quantization: 'Q4_K_M',
      variant: null,
      pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      reasoning: [REASONING_LEVELS.OFF],
    },
  ],
};

void test('hosted discovery requires the designated node, exact model, compatible format and zero prices', () => {
  const config = parseFreeNodes(JSON.stringify([free]));
  assert.deepEqual(allowedModels(config, [published]), [free.id]);
  const entry = published.models[0]!;
  for (const other of [
    { ...published, nodeId: 'b'.repeat(64) },
    ...[
      { quantization: null },
      { modelId: 'another' },
      { variant: 'v2' },
      { reasoning: [REASONING_LEVELS.HIGH] },
      { pricing: { ...entry.pricing, inputAtomicPerMtok: '1' } },
      { pricing: { ...entry.pricing, outputAtomicPerMtok: '1' } },
    ].map((change) => ({ ...published, models: [{ ...entry, ...change }] })),
  ]) {
    assert.deepEqual(allowedModels(config, [other]), []);
  }
  assert.throws(() => parseFreeNodes(JSON.stringify([free, free])));
  assert.throws(() =>
    parseFreeNodes(JSON.stringify([{ ...free, node: 'wrong' }])),
  );
});
void test('pilot accounts have unique handles, numeric ids and independent bridge credentials', () => {
  const owner = { login: 'pilot', id: '19', secret: 'u'.repeat(48) };
  assert.equal(parseAccounts(JSON.stringify([owner])).length, 1);
  for (const extra of [
    owner,
    { ...owner, id: 'anon' },
    { ...owner, login: 'PILOT', id: '29', secret: 's'.repeat(48) },
    { ...owner, login: 'guest', id: '29' },
  ]) {
    assert.throws(() => parseAccounts(JSON.stringify([owner, extra])));
  }
});
void test('a route does not silently change caller, provider, model or payment path', () => {
  const selection = selectModel('openrouter/vendor/model');
  assert.deepEqual(selection, {
    provider: 'openrouter',
    model: 'vendor/model',
  });
  assert.deepEqual(selectModel('test-model'), {
    provider: 'gyblos',
    model: 'test-model',
  });
  for (const model of [
    'custom/model',
    'openrouter/',
    'https://invalid.test',
    'openai/../x',
  ])
    assert.throws(() => selectModel(model));
  const chat = {
    model: 'test-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  assert.equal(safeChat(chat).model, 'test-model');
  for (const other of [
    { gyblos_welcome_only: true },
    { api_key: 'bad' },
    { provider: { order: ['unknown'] } },
    { max_tokens: -1 },
    { max_tokens: 1.5 },
    { messages: [] },
    { stream: 'yes' },
    { base_url: 'https://invalid.test' },
    { models: ['a', 'b'] },
  ]) {
    assert.throws(() => safeChat({ ...chat, ...other }));
  }
});
void test('provider requests default only omitted output limits and reject explicit null', () => {
  const chat = {
    model: 'openrouter/vendor/model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  assert.equal(safeChat(chat).max_tokens, 512);
  assert.equal(
    safeChat({ ...chat, max_completion_tokens: 64 }).max_completion_tokens,
    64,
  );
  for (const field of ['max_completion_tokens', 'max_tokens'])
    assert.throws(() => safeChat({ ...chat, [field]: null }));
});
void test('provider secrets are authenticated against owner and route and never sent to other origins', async () => {
  const key = btoa('x'.repeat(32));
  const raw = 'canary-'.repeat(6);
  const saved = await sealSecret(key, 'a', 'openrouter', raw);
  assert.equal(JSON.stringify(saved).includes(raw), false);
  assert.equal(await openSecret(key, 'a', 'openrouter', saved), raw);
  await assert.rejects(openSecret(key, 'b', 'openrouter', saved));
  await assert.rejects(openSecret(key, 'a', 'openai', saved));
  const call = providerRequest(
    'openrouter',
    raw,
    { model: 'm', messages: [{ role: 'user', content: 'Hi' }] },
    new AbortController().signal,
  );
  assert.equal(new URL(call.url).hostname, 'openrouter.ai');
  assert.equal(call.redirect, 'manual');
  assert.equal(call.headers.get('authorization'), 'Bearer ' + raw);
});
void test('time to first token recognizes native and upstream reasoning deltas', () => {
  for (const field of ['reasoning', 'reasoning_content']) {
    const meter = new StreamMeter();
    const frame = (value: string) =>
      'data: ' +
      JSON.stringify({ choices: [{ delta: { [field]: value } }] }) +
      '\n\n';
    meter.add(frame(''));
    assert.equal(meter.visible, false);
    meter.add(frame('thinking'));
    assert.equal(meter.visible, true);
  }
});
void test('oversized SSE fragments use the gateway size error', () => {
  const meter = new StreamMeter();
  assert.throws(
    () => meter.add('x'.repeat(1024 * 1024 + 1)),
    /request_too_large/,
  );
});
void test('fragmented SSE records real usage, missing counters stay unknown, interrupted requests stay partial', () => {
  const meter = new StreamMeter();
  const delta = 'data: {"choices":[{"delta":{"content":"ok"}}]}\r\n\r\n';
  for (const letter of delta) meter.add(letter);
  assert.equal(meter.done, false);
  assert.equal(meter.visible, true);
  assert.equal(meter.tokens, null);
  meter.add(
    'data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
  );
  assert.equal(meter.done, true);
  assert.deepEqual(meter.tokens, { input: 12, output: 3 });
  const missing = new StreamMeter();
  missing.add('data: [DONE]\n\n');
  assert.equal(missing.tokens, null);
  const failure = new StreamMeter();
  failure.add('data: {"error":{"message":"sensitive"}}\n\ndata: [DONE]\n\n');
  assert.equal(failure.failed, true);
});
