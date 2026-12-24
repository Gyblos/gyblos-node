import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_KINDS,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { TelemetryEvent } from '@gyblos/protocol/telemetry';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import {
  DECLARED_MODEL,
  DECLARED_SELECTION,
} from './support/batch-declared-seller';
import { batchDeferred } from './support/batch-deferred';

const USAGE = {
  inputTokens: 2,
  outputTokens: 3,
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
};

type Product = Awaited<ReturnType<typeof blockProduct>>;

function until(signal: AbortSignal | undefined) {
  return new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason as Error), {
      once: true,
    });
  });
}

async function stopping(
  options: Omit<
    NonNullable<Parameters<typeof blockProduct>[0]>,
    'stopping'
  > = {},
) {
  const halts = new Map<string, AbortController>();
  const cuts: string[] = [];
  const f = await blockProduct({
    ...options,
    stopping: (id) => {
      const halt = halts.get(id)?.signal;
      return halt && { halt, cut: () => cuts.push(id) };
    },
  });
  return {
    f,
    cuts,
    async ask(
      index: number,
      onDelta?: (text: string) => Promise<void>,
      input = f.offers.input,
    ) {
      const { meteringMode, maxTokens, maxAtomic, reasoning } = f.offers.base;
      const quote = await f.offers.quote(index, {
        meteringMode,
        maxTokens,
        maxAtomic,
        reasoning,
      });
      const halt = new AbortController();
      halts.set(quote.offer.requestId, halt);
      return {
        stop: () => halt.abort(),
        answer: f.buyer.execute(quote, input, undefined, onDelta),
      };
    },
  };
}

function settled(f: Product, cumulativeAtomic: string) {
  for (const side of [f.f.buyer, f.f.seller()]) {
    assert.equal(side.snapshot().cumulativeAtomic, cumulativeAtomic);
    assert.equal(side.snapshot().reservedAtomic, '0');
  }
  assert.deepEqual(f.f.calls, ['deposit']);
}

const speak = (pieces: string[], tell?: (input: EngineInput) => void) => {
  return async (input: EngineInput) => {
    for (const text of pieces) await input.onText?.(text);
    tell?.(input);
    return until(input.signal);
  };
};

const answer = (text: string, usage = USAGE) => ({
  text,
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage,
});

const declaredOffer = (f: Parameters<typeof blockProduct>[0]) => ({
  blocks: false,
  declared: true,
  depositAtomic: '100000',
  ...f,
  offer(offers: Product['offers']) {
    offers.live.meter = DECLARED_METER;
    offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
    offers.live.selection = DECLARED_SELECTION;
    offers.live.model = DECLARED_MODEL;
    offers.live.offer = {
      ...offers.live.offer,
      modelId: DECLARED_SELECTION.modelId,
    };
    offers.base.meteringMode = CONTROL_METERING_MODES.DECLARED;
    offers.base.selection = DECLARED_SELECTION;
    offers.base.model = DECLARED_MODEL;
    offers.base.maxTokens = 1000;
    offers.base.maxAtomic = '9000';
    offers.input.maxTokens = 1000;
  },
});

void test('a stopped answer pays the input and the delivered text, and the same channel takes the next question', async (t) => {
  const { f, cuts, ask } = await stopping({ blocks: false });
  t.after(f.close);
  f.offers.generate(speak(['aa', 'bb']));
  let received = '';
  const first = await ask(1, async (text) => {
    received += text;
    if (received === 'aabb') first.stop();
  });
  const result = await first.answer;
  assert.equal(result.text, 'aabb');
  assert.equal(result.finishReason, ENGINE_DONE_REASONS.STOP);
  assert.equal(result.usage.outputTokens, 4);
  settled(f, '48');
  f.offers.generate(async (input) => {
    await input.onText?.('ok!');
    return answer('ok!');
  });
  assert.equal((await (await ask(2)).answer).text, 'ok!');
  settled(f, '88');
  assert.equal(cuts.length, 0);
});

void test('a stop before any text charges nothing and releases both sides', async (t) => {
  const { f, ask } = await stopping({ blocks: false });
  t.after(f.close);
  const started = batchDeferred<void>();
  f.offers.generate(async (input) => {
    started.resolve();
    return until(input.signal);
  });
  const first = await ask(1);
  await started.promise;
  first.stop();
  await assert.rejects(
    first.answer,
    (error: unknown) =>
      error instanceof DeclinedChannelRequest &&
      error.code === SESSION_CODES.REQUEST_DECLINED,
  );
  settled(f, '0');
});

void test('a stop that arrives after the end keeps the full bill', async (t) => {
  const { f, ask } = await stopping({ blocks: false });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('ok!');
    first.stop();
    return answer('ok!');
  });
  const exchange = f.service.exchange;
  f.service.stop = () => false;
  f.service.exchange = (...args) => exchange(...args);
  const first = await ask(1);
  assert.equal((await first.answer).text, 'ok!');
  settled(f, '40');
});

void test('an engine that ignores the stop does not hold the bill', async (t) => {
  const { f, ask } = await stopping({ blocks: false });
  t.after(f.close);
  const ended = batchDeferred<void>();
  t.after(() => ended.resolve());
  f.offers.generate(async (input) => {
    await input.onText?.('aa');
    first.stop();
    await ended.promise;
    await input.onText?.('late');
    return answer('aalate');
  });
  const first = await ask(1);
  const started = performance.now();
  assert.equal((await first.answer).text, 'aa');
  assert.ok(performance.now() - started < 3000);
  settled(f, '32');
});

void test('text that failed to reach the screen stops the answer instead of losing the channel', async (t) => {
  const { f, ask } = await stopping({ blocks: false });
  t.after(f.close);
  f.offers.generate(speak(['aa', 'bb']));
  const first = await ask(1, async () => {
    throw new Error('Synthetic closed response');
  });
  assert.match((await first.answer).text, /^aa(bb)?$/);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
});

void test('an older seller without the notice is cut in under a second, as before', async (t) => {
  const { f, cuts, ask } = await stopping({ blocks: false, olderSeller: true });
  t.after(f.close);
  f.offers.generate(speak(['aa']));
  let stopped = 0;
  const first = await ask(1, async () => {
    stopped = performance.now();
    first.stop();
  });
  await assert.rejects(first.answer);
  assert.ok(performance.now() - stopped < 1000);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  assert.notEqual(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(cuts.length, 1);
});

void test('a stopped block answer pays only the blocks that arrived', async (t) => {
  const { f, ask } = await stopping();
  t.after(f.close);
  f.offers.generate(speak(['aa ', 'bb ', 'c'], () => first.stop()));
  let received = '';
  const first = await ask(1, async (text) => {
    received += text;
  });
  const result = await first.answer;
  assert.equal(result.text, received);
  assert.equal(result.usage.outputTokens, received.length);
  settled(f, String((2 + received.length) * 8));
  const stored = await inspectBatchSession(f.f.buyerOptions.paths);
  assert.equal(stored?.interruptedQuestions, undefined);
  f.offers.generate(async () => answer(received));
  const again = await ask(2);
  assert.equal((await again.answer).text, received);
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('a stop never interrupts the signature of the last block', async (t) => {
  const undelivered: string[] = [];
  const { f, cuts, ask } = await stopping({
    olderSeller: true,
    onUndelivered: (nodeId) => {
      undelivered.push(nodeId);
    },
  });
  t.after(f.close);
  const { exchange } = f.service;
  f.service.exchange = (request, peer, signal, onDelta, blocks, ...tail) =>
    exchange(
      request,
      peer,
      signal,
      onDelta,
      blocks &&
        ((checkpoint, accept) =>
          blocks(checkpoint, async (voucher) => {
            if (checkpoint.terminal) {
              first.stop();
              await sleep(500);
            }
            await accept(voucher);
          })),
      ...tail,
    );
  const first = await ask(1);
  assert.equal((await first.answer).text, BLOCK_TEXT);
  settled(f, String((2 + BLOCK_TEXT.length) * 8));
  assert.deepEqual([undelivered, cuts], [[], []]);
});

for (const [seller, olderSeller, delayMs, outcome] of [
  ['the seller still bills the stop', false, 5200, ['aa ', '40', 0]],
  ['an older seller is cut at once', true, 1200, ['aa ', '32', 1]],
] as const)
  void test(`a stop waits for a slow signed block, then ${seller}`, async (t) => {
    const { f, cuts, ask } = await stopping({ olderSeller });
    t.after(f.close);
    f.offers.generate(speak(['aa ', 'b']));
    const { exchange } = f.service;
    f.service.exchange = (request, peer, signal, onDelta, blocks, ...tail) =>
      exchange(
        request,
        peer,
        signal,
        onDelta,
        blocks &&
          ((checkpoint, accept) =>
            blocks(checkpoint, async (voucher) => {
              if (!checkpoint.terminal) {
                first.stop();
                await sleep(delayMs);
              }
              await accept(voucher);
            })),
        ...tail,
      );
    let received = '';
    let delivered = 0;
    const first = await ask(1, async (text) => {
      received += text;
      delivered = performance.now();
    });
    const [result] = await Promise.allSettled([first.answer]);
    assert.ok(performance.now() - delivered < 1000);
    assert.equal(result.status, olderSeller ? 'rejected' : 'fulfilled');
    assert.deepEqual(
      [received, f.f.buyer.snapshot().cumulativeAtomic, cuts.length],
      outcome,
    );
    if (olderSeller) return;
    settled(f, '40');
    f.service.exchange = exchange;
    f.offers.generate(async () => answer('aa '));
    assert.equal((await (await ask(2)).answer).text, 'aa ');
    assert.deepEqual(f.f.calls, ['deposit']);
  });

void test('a stop before any text is recorded as cancelled, not as an engine failure', async (t) => {
  const records: TelemetryEvent[] = [];
  const { f, ask } = await stopping({
    blocks: false,
    telemetry: {
      sink: {
        emit(record) {
          records.push(record);
        },
        async flush() {},
        async close() {
          return { emitted: records.length, dropped: 0, failed: false };
        },
      },
      engineKind: () => ENGINE_KINDS.OLLAMA,
    },
  });
  t.after(f.close);
  f.offers.generate(async (input) => {
    first.stop();
    return until(input.signal);
  });
  const first = await ask(1);
  await assert.rejects(first.answer);
  assert.deepEqual(
    records.flatMap((record) => ('code' in record ? [record.code] : [])),
    [FREE_EXECUTION_CODES.CANCELLED],
  );
});

void test('a block answer stopped before its first block charges nothing', async (t) => {
  const { f, ask } = await stopping();
  t.after(f.close);
  f.offers.generate(speak(['a'], () => first.stop()));
  const first = await ask(1);
  await assert.rejects(first.answer, { code: SESSION_CODES.REQUEST_DECLINED });
  settled(f, '0');
});

void test('a stopped declared answer bills the counts the provider already gave', async (t) => {
  const { f, ask } = await stopping(declaredOffer({}));
  t.after(f.close);
  f.offers.generate(async (input) => {
    input.onRunningUsage?.({ inputTokens: 7 });
    await input.onText?.('x'.repeat(50));
    input.onRunningUsage?.({ outputTokens: 20 });
    await input.onText?.('y'.repeat(25));
    first.stop();
    return until(input.signal);
  });
  const first = await ask(1);
  const { usage } = await first.answer;
  assert.deepEqual(usage, { inputTokens: 7, outputTokens: 25 });
  settled(f, String(32 * 8));
});
