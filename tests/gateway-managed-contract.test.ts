import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseFreeNodes,
  record,
  safeChat,
  selectModel,
} from '@gyblos/gateway/contract';

import { sampleChat } from './support/gateway';
import { managedGateway, paidInput } from './support/gateway-managed';

void test('managed chat accepts Pi text parts, preserves their order and captures once', async (t) => {
  const gateway = await managedGateway(t);
  await gateway.fund();
  const key = await gateway.spend();
  const parts = [
    { type: 'text', text: 'first' },
    { type: 'text', text: 'second' },
  ];
  const messages = [
    { role: 'system', content: 'system' },
    { role: 'user', content: parts },
  ];
  const response = await gateway.post(key, { ...paidInput, messages });
  assert.equal(response.status, 200);
  await response.body?.cancel();
  assert.equal(gateway.calls.length, 1);
  const data = gateway.calls[0]?.body;
  assert.ok(record(data) && record(data.chat));
  assert.deepEqual(data.chat.messages, messages);
  const entries = await gateway.entries();
  assert.equal(entries.filter((row) => row.kind === 'capture').length, 1);
  assert.equal((await gateway.balance()).heldMicros, 0);
});

void test('invalid or mixed content never dispatches or holds credits on managed chat', async (t) => {
  const gateway = await managedGateway(t);
  await gateway.fund();
  const key = await gateway.spend();
  const text = { type: 'text', text: 'visible' };
  const before = await gateway.balance();
  for (const content of [
    [],
    [null],
    [
      text,
      { type: 'image_url', image_url: { url: 'https://example.invalid' } },
    ],
    [text, { type: 'input_text', text: 'second' }],
    [{ ...text, text: 3 }],
    [{ ...text, metadata: {} }],
    [text, 'more'],
  ]) {
    const response = await gateway.post(key, {
      ...paidInput,
      messages: [{ role: 'user', content }],
    });
    assert.equal(response.status, 400);
    await response.body?.cancel();
  }
  assert.equal(gateway.calls.length, 0);
  assert.deepEqual(await gateway.balance(), before);
});

void test('only an explicit managed alias selects a paid Gyblos route', () => {
  assert.deepEqual(selectModel('managed/qwen'), {
    provider: 'managed',
    model: 'qwen',
  });
  assert.deepEqual(selectModel('qwen'), { provider: 'gyblos', model: 'qwen' });
  assert.equal(selectModel('openrouter/managed/qwen').provider, 'openrouter');
  for (const model of [
    'managed/',
    'managed/../qwen',
    'managed/qwen/foo',
    'managed//qwen',
  ])
    assert.throws(() => safeChat({ ...sampleChat, model }));
  assert.throws(() =>
    parseFreeNodes(
      JSON.stringify([
        {
          id: 'managed/qwen',
          node: 'c'.repeat(64),
          variant: null,
          quantization: null,
        },
      ]),
    ),
  );
});
