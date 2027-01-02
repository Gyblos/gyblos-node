import assert from 'node:assert/strict';
import { test } from 'node:test';

import { StreamMeter } from '@gyblos/gateway/usage';

import {
  managedGateway,
  paidInput,
  paidReply,
} from './support/gateway-managed';

const start = {
  id: 'chat-1',
  model: 'private-name',
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
  private: 'internal',
};
function terminal() {
  return {
    ...paidReply(),
    id: 'chat-1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  };
}
function line(frame: unknown) {
  return 'data: ' + JSON.stringify(frame) + '\n\n';
}
function stream(body: string) {
  const buffer = new TextEncoder().encode(body);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < buffer.byteLength; offset += 9)
          controller.enqueue(buffer.slice(offset, offset + 9));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
void test('the SSE meter can redact frame metadata without losing measured usage', () => {
  const meter = new StreamMeter();
  const text = meter.add(line(terminal()) + 'data: [DONE]\n\n', (frame) => ({
    choices: frame.choices,
  }));
  assert.ok(!text.includes('gyblos_payment'));
  assert.equal(meter.done, true);
  assert.deepEqual(meter.tokens, { input: 10, output: 5 });
});
void test('managed streams forward content and close after one verified approval', async (t) => {
  const f = await managedGateway(t, async () =>
    stream(line(start) + line(terminal()) + 'data: [DONE]\n\n'),
  );
  await f.fund();
  const reply = await f.post(await f.spend(), { ...paidInput, stream: true });
  assert.equal(reply.status, 200);
  const body = await reply.text();
  assert.match(body, /"content":"hi"/);
  assert.match(body, /"model":"managed\/first"/);
  assert.ok(body.endsWith('data: [DONE]\n\n'));
  assert.doesNotMatch(
    body,
    /gyblos_payment|private-name|internal|cumulativeAtomic/,
  );
  assert.equal((await f.balance()).availableMicros, 4_999_800);
  assert.equal((await f.balance()).heldMicros, 0);
});
void test('a stream without a verified terminal approval cannot emit a success marker or release the hold', async (t) => {
  const bad = terminal();
  bad.gyblos_payment.expectedAtomic = '100';
  for (const tail of ['', line(bad) + 'data: [DONE]\n\n', 'data: [DONE]\n\n']) {
    const f = await managedGateway(t, async () => stream(line(start) + tail));
    await f.fund();
    const reply = await f.post(await f.spend(), { ...paidInput, stream: true });
    assert.equal(reply.status, 200);
    const body = await reply.text();
    assert.doesNotMatch(body, /\[DONE\]|gyblos_payment/);
    assert.match(body, /upstream_interrupted/);
    assert.equal((await f.balance()).heldMicros, 502000);
    assert.equal(
      (await f.entries()).filter((row) => row.kind === 'release').length,
      0,
    );
  }
});
