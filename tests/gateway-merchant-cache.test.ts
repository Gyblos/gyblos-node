import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { approvalFor } from '@gyblos/gateway/managed-pricing';

import { asMap } from './support/gateway';
import { completion, merchantFlow } from './support/gateway-merchant-flow';

async function terminal(reply: Response, stream: boolean) {
  assert.equal(reply.status, 200);
  if (!stream) return asMap(reply);
  const events = (await reply.text()).trim().split('\n\n');
  assert.equal(events.pop(), 'data: [DONE]');
  assert.ok(
    events.every(
      (frame, index) =>
        index === events.length - 1 || !frame.includes('prompt_tokens_details'),
    ),
  );
  const last = events.pop();
  assert.ok(last && last.startsWith('data: '));
  const value: unknown = JSON.parse(last.slice('data: '.length));
  assert.ok(record(value));
  return value;
}

void test('merchant HTTPS carries only measured cache reads in JSON and SSE without changing the approved amount', async (t) => {
  const flow = await merchantFlow(t, {
    actualHttp: true,
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      const body: unknown = await request.json();
      assert.ok(id && record(body));
      return completion(id, body.stream === true, body.stream ? 0 : 19);
    },
  });
  const json = flow.input();
  const stream = flow.input(true);
  const replies = await Promise.all([flow.run(json), flow.run(stream)]);
  for (const [index, response] of replies.entries()) {
    const cached = index === 0 ? 19 : 0;
    const answer = await terminal(response, index === 1);
    assert.deepEqual(answer.usage, {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
      prompt_tokens_details: { cached_tokens: cached },
    });
    assert.doesNotMatch(JSON.stringify(answer), /cache-canary/);
    const evidence = approvalFor(answer, flow.terms, 1024);
    assert.equal(evidence.cachedInputTokens, cached);
    assert.equal(evidence.approvedAtomic, '82');
    assert.equal(evidence.costMicros, 83);
  }
  assert.equal(
    flow.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
    '164',
  );
  assert.equal(
    flow.service().runtime.seller.active().snapshot().cumulativeAtomic,
    '164',
  );
  await flow.restart();
  const receipt = await asMap(
    await flow
      .service()
      .operator.run(
        'receipt',
        { requestId: json.requestId, seller: json.seller },
        new AbortController().signal,
      ),
  );
  assert.deepEqual(receipt.usage, {
    prompt_tokens: 25,
    completion_tokens: 128,
    total_tokens: 153,
  });
  assert.equal(approvalFor(receipt, flow.terms, 1024).approvedAtomic, '82');
  assert.equal(flow.calls.length, 2);
});

void test('missing or invalid cache counts stay unknown without interrupting merchant delivery', async (t) => {
  const readings = [undefined, -1, 0.5, 26];
  const flow = await merchantFlow(t, {
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      const body: unknown = await request.json();
      assert.ok(id && record(body));
      return completion(id, body.stream === true, readings.shift());
    },
  });
  for (const stream of [true, false, true, false]) {
    const answer = await terminal(await flow.run(flow.input(stream)), stream);
    assert.deepEqual(answer.usage, {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
    });
    assert.equal(approvalFor(answer, flow.terms, 1024).approvedAtomic, '82');
  }
});
