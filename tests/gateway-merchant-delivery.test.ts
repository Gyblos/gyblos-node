import assert from 'node:assert/strict';
import { test } from 'node:test';

import { completion, merchantFlow } from './support/gateway-merchant-flow';

void test('a large final delta and its receipt cannot interrupt another acknowledged stream', async (t) => {
  let large = '';
  const payload = 'x'.repeat(1024 * 1024 - 520);
  const f = await merchantFlow(t, {
    send: async (req) => {
      const id = req.headers.get('x-request-id');
      assert.ok(id);
      if (id !== large) return completion(id, true);
      const terminal = {
        choices: [{ delta: { content: payload }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 25, completion_tokens: 128, total_tokens: 153 },
      };
      return new Response(
        'data: ' + JSON.stringify(terminal) + '\n\ndata: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  const first = f.input(true);
  const second = f.input(true);
  large = first.requestId;
  const [a, b] = await Promise.all([f.run(first), f.run(second)]);
  const { buyer, runtime } = f.service();
  assert.equal(runtime.buyer.buyer.snapshot().cumulativeAtomic, '164');
  assert.equal(
    buyer.findRequest(large)?.batchId,
    buyer.findRequest(second.requestId)?.batchId,
  );
  const small = await b.text();
  assert.ok(small.endsWith('data: [DONE]\n\n'));
  assert.ok(small.includes(second.requestId));
  assert.equal(a.status, 200);
  const text = await a.text();
  assert.ok(text.includes(payload));
  assert.ok(text.endsWith('data: [DONE]\n\n'));
  assert.equal(text.split('gyblos_payment').length, 2);
  assert.equal(f.calls.length, 2);
});
void test('private approval metadata has its own bounded allowance over the public answer', async (t) => {
  const payload = 'a'.repeat(1024 * 1024 - 345);
  const f = await merchantFlow(t, {
    send: async () => {
      const chunk =
        'data: ' +
        JSON.stringify({ choices: [{ delta: { content: payload } }] }) +
        '\n\n';
      const terminal = {
        choices: [{ delta: {}, finish_reason: 'length' }],
        usage: { prompt_tokens: 25, completion_tokens: 128, total_tokens: 153 },
      };
      return new Response(
        chunk.repeat(4) +
          'data: ' +
          JSON.stringify(terminal) +
          '\n\ndata: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  const response = await f.run(f.input(true));
  const text = await response.text();
  assert.ok(text.length > 4 * 1024 * 1024);
  assert.equal(text.split(payload).length, 5);
  assert.ok(text.endsWith('data: [DONE]\n\n'));
  assert.equal(text.split('gyblos_payment').length, 2);
  assert.equal(f.calls.length, 1);
});
