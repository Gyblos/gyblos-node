import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { approvalFor } from '@gyblos/gateway/managed-pricing';
import { JOURNAL_PHASE } from '@gyblos/gateway/merchant-journal';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import { completion, merchantFlow } from './support/gateway-merchant-flow';

void test('two HTTP inferences share one approval, keep unique receipts and reuse one deposit', async (t) => {
  const f = await merchantFlow(t, { actualHttp: true });
  const first = f.input();
  const second = f.input(true);
  const replies = await Promise.all([f.run(first), f.run(second)]);
  const result = await asMap(replies[0]);
  assert.equal(replies[0].status, 200);
  assert.equal(result.lineId, first.requestId);
  assert.equal(approvalFor(result, f.terms, 1024).costMicros, 83);
  const stream = await replies[1].text();
  assert.ok(stream.includes('token-' + second.requestId));
  assert.ok(!stream.includes(first.requestId));
  assert.ok(stream.includes(String(result.batchId)));
  assert.ok(stream.endsWith('data: [DONE]\n\n'));
  const pair = f.service();
  assert.equal(
    pair.buyer.findRequest(first.requestId)?.batchId,
    pair.seller.findRequest(second.requestId)?.batchId,
  );
  assert.equal(
    pair.buyer.findRequest(first.requestId)?.phase,
    JOURNAL_PHASE.ACKNOWLEDGED,
  );
  assert.equal(pair.runtime.buyer.buyer.snapshot().cumulativeAtomic, '164');
  assert.equal(pair.runtime.seller.active().snapshot().cumulativeAtomic, '164');
  assert.equal(f.paths.filter((p) => p === MERCHANT_PATHS.APPROVE).length, 1);
  assert.equal((await f.run(first)).status, 409);
  assert.equal(f.calls.length, 2);
  const another = await f.run(f.input());
  assert.equal(another.status, 200);
  assert.equal(f.calls.length, 3);
  assert.equal(pair.runtime.buyer.buyer.snapshot().cumulativeAtomic, '246');
  assert.deepEqual(f.rig.calls, ['deposit']);
  const settled = await pair.operator.closeChannel();
  assert.equal(settled.chargedAtomic, '246');
  assert.equal(settled.refundedAtomic, '999754');
});

void test('unverified calls cannot reserve a channel, use an unapproved tariff or exceed the configured exposure', async (t) => {
  const f = await merchantFlow(t, { maxBatchAtomic: '890' });
  for (const change of [
    { seller: '0'.repeat(64) },
    { maxAtomic: '894' },
    { prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' } },
    {},
    { unknown: true },
  ]) {
    const response = await f.run({ ...f.input(), ...change });
    assert.ok(response.status >= 400);
    const body = await asMap(response);
    assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.rig.calls.length, 0);
});

void test('an oversized merchant input cannot freeze a concurrent valid request or a later batch', async (t) => {
  const f = await merchantFlow(t, {
    send: async (request) => {
      const input: unknown = await request.json();
      const response = completion(request.headers.get('x-request-id')!, false);
      if (JSON.stringify(input).includes('oversize')) {
        return Response.json({
          ...(await asMap(response)),
          usage: {
            prompt_tokens: 4097,
            completion_tokens: 128,
            total_tokens: 4225,
          },
        });
      }
      return response;
    },
  });
  const invalid = f.input();
  invalid.chat.messages = [
    { role: 'user', content: 'oversize' + 'x'.repeat(f.terms.maxInputTokens) },
  ];
  const valid = f.input();
  const replies = await Promise.all([f.run(invalid), f.run(valid)]);
  assert.deepEqual(
    replies.map((reply) => reply.status),
    [400, 200],
  );
  const body = await asMap(replies[0]);
  assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
  assert.deepEqual(f.calls, [valid.requestId]);
  assert.equal(f.service().buyer.findRequest(invalid.requestId), undefined);
  assert.equal(f.service().runtime.buyer.buyer.snapshot().reservedAtomic, '0');
  assert.equal((await f.run(f.input())).status, 200);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a lost approval acknowledgement reconciles after both peers restart without a second inference', async (t) => {
  const f = await merchantFlow(t);
  f.behavior.lostAck = true;
  const input = f.input();
  const reply = await f.run(input);
  assert.equal(reply.status, 502);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.APPROVED,
  );
  f.behavior.lostAck = false;
  await f.restart();
  await f.service().operator.recover();
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.ACKNOWLEDGED,
  );
  const receipt = await asMap(
    await f
      .service()
      .operator.run(
        'receipt',
        { requestId: input.requestId, seller: input.seller },
        new AbortController().signal,
      ),
  );
  assert.equal(receipt.model, input.chat.model);
  assert.equal(receipt.id, 'chatcmpl-' + input.requestId);
  assert.equal(approvalFor(receipt, f.terms, 1024).approvedAtomic, '82');
  assert.ok(!JSON.stringify(receipt).includes('token-'));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
  assert.equal((await f.run(f.input())).status, 200);
  assert.equal(
    f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
    '164',
  );
});

void test('unknown work blocks the channel without resending or claiming a charge', async (t) => {
  const f = await merchantFlow(t);
  f.behavior.loseAnswer = true;
  const input = f.input();
  assert.equal((await f.run(input)).status, 502);
  assert.equal(f.calls.length, 1);
  f.behavior.loseAnswer = false;
  await f.restart();
  assert.ok((await f.run(f.input())).status >= 400);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.RESERVED,
  );
  assert.equal(
    f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
    '0',
  );
});

void test(
  '200 parallel HTTP streams share a single native payment reservation and settle in reverse completion order',
  { timeout: 120000 },
  async (t) => {
    const waiting = new Map<
      string,
      ReturnType<typeof batchDeferred<Response>>
    >();
    let peak = 0;
    const f = await merchantFlow(t, {
      actualHttp: true,
      send: async (request) => {
        const id = request.headers.get('x-request-id');
        assert.ok(id);
        const part = batchDeferred<Response>();
        waiting.set(id, part);
        peak = Math.max(peak, waiting.size);
        if (waiting.size === 200) {
          for (const [requestId, pending] of [...waiting.entries()].reverse())
            pending.resolve(completion(requestId, true));
        }
        return part.promise;
      },
    });
    const reads = t.mock.method(f.service().seller, 'get');
    const inputs = Array.from({ length: 200 }, () => f.input(true));
    const results = await Promise.all(
      inputs.map(async (input) => {
        const response = await f.run(input, AbortSignal.timeout(60000));
        const text = await response.text();
        return {
          id: input.requestId,
          status: response.status,
          matched: text.includes('token-' + input.requestId),
          done: text.endsWith('data: [DONE]\n\n'),
        };
      }),
    );
    assert.equal(peak, 200);
    assert.equal(new Set(f.calls).size, 200);
    assert.equal(
      results.filter((item) => item.matched && item.done && item.status === 200)
        .length,
      200,
    );
    assert.equal(f.paths.filter((p) => p === MERCHANT_PATHS.RESERVE).length, 1);
    assert.equal(f.paths.filter((p) => p === MERCHANT_PATHS.APPROVE).length, 1);
    assert.equal(
      f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
      '16400',
    );
    assert.equal(
      f.service().runtime.seller.active().snapshot().cumulativeAtomic,
      '16400',
    );
    assert.deepEqual(f.rig.calls, ['deposit']);
    const settled = await f.service().operator.closeChannel();
    assert.equal(settled.chargedAtomic, '16400');
    assert.equal(settled.refundedAtomic, '983600');
    assert.ok(
      reads.mock.callCount() <= 6,
      'read the complete manifest only at batch boundaries',
    );
  },
);
void test('the original model and finish reason belong to the durable receipt even after reconfiguration', async (t) => {
  const f = await merchantFlow(t, {
    send: async () =>
      Response.json({
        choices: [
          {
            message: { role: 'assistant', content: 'private' },
            finish_reason: 'length',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      }),
  });
  const input = f.input();
  assert.equal((await f.run(input)).status, 200);
  f.terms.model = 'unrelated-model';
  await f.restart();
  const recovered = await asMap(
    await f
      .service()
      .operator.run(
        'receipt',
        { requestId: input.requestId, seller: input.seller },
        new AbortController().signal,
      ),
  );
  assert.equal(recovered.model, input.chat.model);
  assert.equal(recovered.id, 'chatcmpl-' + input.requestId);
  assert.deepEqual(recovered.choices, [{ index: 0, finish_reason: 'length' }]);
  assert.ok(!JSON.stringify(recovered).includes('private'));
  assert.equal(f.calls.length, 1);
});
