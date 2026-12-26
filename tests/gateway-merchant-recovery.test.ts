import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { JOURNAL_PHASE } from '@gyblos/gateway/merchant-journal';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import { merchantFlow } from './support/gateway-merchant-flow';

for (const fault of ['lostReserve', 'dropReserve'] as const) {
  void test(
    'an untouched batch recovers zero cost after a reservation disconnect: ' +
      fault,
    async (t) => {
      const f = await merchantFlow(t);
      const input = f.input();
      f.behavior[fault] = true;
      const first = await f.run(input);
      assert.equal(first.status, 502);
      const body = await asMap(first);
      assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
      assert.equal(f.calls.length, 0);
      f.behavior[fault] = false;
      await f.restart();
      const { operator, runtime, buyer } = f.service();
      await operator.recover();
      await operator.recover();
      assert.equal(runtime.buyer.buyer.snapshot().reservedAtomic, '0');
      assert.equal(runtime.seller.active().snapshot().reservedAtomic, '0');
      assert.equal(runtime.buyer.buyer.snapshot().cumulativeAtomic, '0');
      assert.equal(
        buyer.findRequest(input.requestId)?.phase,
        JOURNAL_PHASE.ACKNOWLEDGED,
      );
      const receipt = await operator.run(
        'receipt',
        { requestId: input.requestId, seller: input.seller },
        new AbortController().signal,
      );
      assert.equal(receipt.status, 422);
      assert.equal((await asMap(receipt)).lineId, input.requestId);
      assert.equal(f.calls.length, 0);
      assert.equal((await f.run(f.input())).status, 200);
      assert.equal(f.calls.length, 1);
      assert.deepEqual(f.rig.calls, ['deposit']);
      assert.equal((await operator.closeChannel()).chargedAtomic, '82');
    },
  );
}

void test('losing a verified invoice never re-executes the original prompt', async (t) => {
  const f = await merchantFlow(t);
  f.behavior.lostInvoice = true;
  const input = f.input();
  assert.equal((await f.run(input)).status, 502);
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.READY,
  );
  f.behavior.lostInvoice = false;
  await f.restart();
  await f.service().operator.recover();
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.ACKNOWLEDGED,
  );
  assert.equal(f.paths.filter((p) => p === MERCHANT_PATHS.APPROVE).length, 1);
  assert.deepEqual(f.calls, [input.requestId]);
  assert.equal((await f.service().operator.closeChannel()).chargedAtomic, '82');
});

void test(
  'streaming forwards a token before final accounting, and rejects a second call at seller capacity',
  { timeout: 30000 },
  async (t) => {
    const barrier = batchDeferred<void>();
    const f = await merchantFlow(t, {
      capacity: 1,
      actualHttp: true,
      send: async () => {
        const encode = (data: unknown) =>
          new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n');
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(out) {
              out.enqueue(
                encode({
                  choices: [
                    { delta: { content: 'early' }, finish_reason: null },
                  ],
                }),
              );
              await barrier.promise;
              out.enqueue(
                encode({
                  choices: [
                    { delta: { content: 'late' }, finish_reason: 'stop' },
                  ],
                }),
              );
              out.enqueue(
                encode({
                  choices: [],
                  usage: {
                    prompt_tokens: 25,
                    completion_tokens: 128,
                    total_tokens: 153,
                  },
                }),
              );
              out.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
              out.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    const request = f.input(true);
    const response = await f.run(request);
    const reader = response.body?.getReader();
    assert.ok(reader);
    try {
      const part = new TextDecoder().decode((await reader.read()).value);
      assert.match(part, /early/);
      assert.doesNotMatch(part, /late|gyblos_payment|DONE/);
      assert.equal(
        f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
        '0',
      );
      assert.equal((await f.run(f.input())).status, 429);
      assert.equal((await f.run(request)).status, 409);
    } finally {
      barrier.resolve();
    }
    let rest = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest += new TextDecoder().decode(next.value);
    }
    assert.match(rest, /late/);
    assert.match(rest, /gyblos_payment/);
    assert.ok(rest.endsWith('data: [DONE]\n\n'));
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
      '82',
    );
  },
);
