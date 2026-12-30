import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';

async function channel(
  t: TestContext,
  width: number,
  target?: number,
  firstWord = 8,
) {
  const f = await blockProduct({
    maxInFlight: width,
    blockTargetTokens: target,
    depositAtomic: '10000',
    settleInterrupted: true,
  });
  t.after(f.close);
  const text = 'a'.repeat(firstWord) + ' bbbbbbb'.repeat(16) + ' z';
  const input = { ...f.offers.input, maxTokens: text.length };
  const quote = (id: number) =>
    f.offers.quote(id, {
      maxTokens: text.length,
      maxAtomic: '2000',
      ...(width > 1 && { blockWindow: width }),
    });
  f.offers.generate(async (request) => {
    await request.onText?.(text);
    return {
      text,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: text.length,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  return { f, input, quote, text };
}

for (const [width, target, expected] of [
  [2, undefined, [8, 72, 136, 138]],
  [128, undefined, [8, 72, 136, 138]],
  [129, undefined, [64, 128, 136, 138]],
  [500, undefined, [64, 128, 136, 138]],
  [1, undefined, [64, 128, 136, 138]],
  [2, 64, [64, 128, 136, 138]],
] as const)
  void test(
    'signed checkpoints for width ' +
      width +
      ' with ' +
      (target ?? 'default') +
      ' token target',
    async (t) => {
      const { f, input, quote, text } = await channel(t, width, target);
      const checkpoints = t.mock.method(f.f.seller(), 'checkpoint');
      const visible: string[] = [];
      const amounts: string[] = [];
      const answer = await f.buyer.execute(
        await quote(1),
        input,
        t.signal,
        async (fragment) => {
          visible.push(fragment);
          amounts.push(f.f.buyer.snapshot().cumulativeAtomic);
        },
      );
      assert.equal(answer.text, text);
      assert.equal(visible.join(''), text);
      const intents = checkpoints.mock.calls.map((call) => call.arguments[0]);
      assert.deepEqual(
        intents.map((item) => item.usage.outputTokens),
        expected,
      );
      assert.deepEqual(
        intents.map((item) => item.terminal),
        [false, false, false, true],
      );
      assert.deepEqual(
        amounts,
        expected.map((n) => String(8 * (2 + n))),
      );
      assert.equal((await f.buyer.close()).chargedAtomic, '1120');
    },
  );

void test('cancelling the first window prefix pays only its signed tokens and leaves the channel reusable', async (t) => {
  const { f, input, quote, text } = await channel(t, 2);
  const stop = new AbortController();
  const visible: string[] = [];
  await assert.rejects(
    f.buyer.execute(await quote(1), input, stop.signal, async (fragment) => {
      visible.push(fragment);
      stop.abort();
    }),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.deepEqual(visible, [text.slice(0, 9)]);
  for (const peer of [f.f.buyer, f.f.seller()]) {
    assert.equal(peer.snapshot().cumulativeAtomic, '80');
    assert.equal(peer.snapshot().reservedAtomic, '0');
  }
  const next = await f.buyer.execute(await quote(2), input, t.signal);
  assert.equal(next.text, text);
  assert.deepEqual(f.f.calls, ['deposit']);
  assert.equal((await f.buyer.close()).chargedAtomic, '1200');
});

void test('an indivisible prefix waits for certification and stays hidden if the buyer cannot sign', async (t) => {
  const { f, input, quote } = await channel(t, 2, undefined, 11);
  const attempted: number[] = [];
  t.mock.method(
    f.f.buyer,
    'approveBlock',
    async (intent: Parameters<typeof f.f.buyer.approveBlock>[0]) => {
      attempted.push(intent.usage.outputTokens);
      throw new Error('Synthetic signing failure');
    },
  );
  const visible: string[] = [];
  await assert.rejects(
    f.buyer.execute(await quote(1), input, t.signal, async (fragment) => {
      visible.push(fragment);
    }),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.deepEqual(attempted, [11]);
  assert.deepEqual(visible, []);
  for (const peer of [f.f.buyer, f.f.seller()])
    assert.equal(peer.snapshot().cumulativeAtomic, '0');
});
