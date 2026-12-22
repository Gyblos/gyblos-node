import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import { SELLER_ENGINE_FAILURE } from '@gyblos/node/constants';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchChannelResponse,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { EngineError, type EngineInput } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const until = (signal: AbortSignal | undefined) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason as Error), {
      once: true,
    });
  });

async function seller(t: TestContext, declared = false) {
  const rig = await sessionRig({ depositAtomic: '100000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  let patch: Partial<InferenceOfferV2> = {};
  if (declared) {
    const meteringMode = CONTROL_METERING_MODES.DECLARED;
    offers.live.meter = DECLARED_METER;
    offers.live.meteringMode = meteringMode;
    offers.live.offer.reasoning = [REASONING_LEVELS.LOW];
    patch = {
      meteringMode,
      maxTokens: 1000,
      maxAtomic: '9000',
      reasoning: REASONING_LEVELS.LOW,
    };
  }
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async () => true,
    backend: () => ({
      inspect: async () => ({
        terms: rig.terms,
        snapshot: rig.seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => rig.seller(),
    }),
    async dispose() {},
  };
  const host = await startSellerSessionHost({
    registry,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  await rig.open();
  const peer = rig.terms.buyerNodeId;
  const channelId = rig.seller().snapshot().channelId;
  let index = 0;
  return {
    rig,
    offers,
    peer,
    channelId,
    stop: host.service.stop!,
    async ask(
      signal = new AbortController().signal,
      onDelta: (text: string) => Promise<void> = async () => {},
    ) {
      const quote = await offers.quote(++index, patch);
      const { requestId } = quote.offer;
      const request = parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId,
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(channelId, quote, {
          ...offers.input,
          maxTokens: patch.maxTokens ?? offers.input.maxTokens,
        }),
      });
      const running = host.service.exchange(request, peer, signal, onDelta);
      void running.catch(() => undefined);
      return {
        target: { channelId, requestId },
        answer: running.then(async (result) => {
          await batchChannelResponse(request, result);
          assert.ok('value' in result);
          return result;
        }),
      };
    },
    async prepare() {
      return host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: '78'.repeat(16),
          method: BATCH_METHODS.PREPARE,
          params: { terms: rig.terms, quote: await offers.quote(++index) },
        }),
        peer,
        new AbortController().signal,
      );
    },
  };
}

function speaking(offers: Awaited<ReturnType<typeof batchOfferFixture>>) {
  const spoke = batchDeferred<void>();
  offers.generate(async (input) => {
    await input.onText?.('aa');
    spoke.resolve();
    return until(input.signal);
  });
  return spoke.promise;
}

void test('only the buyer that asked can stop its own running question', async (t) => {
  const f = await seller(t);
  const spoke = speaking(f.offers);
  const { target, answer } = await f.ask();
  await spoke;
  assert.equal(f.stop(target, 'ff'.repeat(32)), false);
  assert.equal(
    f.stop({ ...target, requestId: '99'.repeat(16) }, f.peer),
    false,
  );
  assert.equal(f.stop({ ...target, channelId: 'other' }, f.peer), false);
  assert.equal(f.stop(target, f.peer), true);
  assert.equal(f.stop(target, f.peer), true);
  const { value, bill } = await answer;
  assert.equal(value.text, 'aa');
  assert.equal(bill.chargedAtomic, '32');
  assert.equal(f.stop(target, f.peer), false);
});

void test('a clean stop never counts as unpaid, with or without text', async (t) => {
  const f = await seller(t);
  for (let index = 0; index <= SELLER_LONG_REQUESTS.maxCuts; index++) {
    const started = batchDeferred<void>();
    f.offers.generate(async (input) => {
      started.resolve();
      return until(input.signal);
    });
    const { target, answer } = await f.ask();
    await started.promise;
    assert.equal(f.stop(target, f.peer), true);
    await assert.rejects(answer, { code: SESSION_CODES.REQUEST_DECLINED });
    assert.equal(f.rig.seller().snapshot().reservedAtomic, '0');
  }
  assert.ok('terms' in (await f.prepare()));
});

void test('short questions cut without a signature count toward the same limit', async (t) => {
  const f = await seller(t);
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const spoke = speaking(f.offers);
    const connection = new AbortController();
    const { answer } = await f.ask(connection.signal);
    await spoke;
    connection.abort();
    await assert.rejects(answer);
  }
  await assert.rejects((await f.ask()).answer, { code: SESSION_CODES.LIMIT });
  await assert.rejects(f.prepare(), { code: SESSION_CODES.LIMIT });
  f.rig.time(f.rig.now() + SELLER_LONG_REQUESTS.windowMs);
  await assert.rejects(f.prepare(), (error: { code?: string }) => {
    return error.code !== SESSION_CODES.BUSY;
  });
});

for (const [name, published, failure, counts] of [
  ['a seller failure before any text', false, new Error('Synthetic'), false],
  ['a seller failure after some text', true, new Error('Synthetic'), false],
  [
    'an invalid answer after some text',
    true,
    new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE),
    true,
  ],
] as const)
  void test(`${name} ${counts ? 'counts' : 'never counts'} toward the limit`, async (t) => {
    const f = await seller(t);
    f.offers.generate(async (input) => {
      if (published) await input.onText?.('aa');
      throw failure;
    });
    for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++)
      await assert.rejects(
        (await f.ask()).answer,
        (error: { code?: string } & Record<symbol, unknown>) =>
          error.code === PAID_EXECUTION_CODES.ENGINE &&
          (!counts || error[SELLER_ENGINE_FAILURE] !== undefined),
      );
    const prepared = f.prepare();
    if (counts) await assert.rejects(prepared, { code: SESSION_CODES.LIMIT });
    else assert.ok('terms' in (await prepared));
  });

void test('an answer whose delivery fails counts even when the engine reports the failure', async (t) => {
  const f = await seller(t);
  f.offers.generate(async (input) => {
    await input.onText?.('aa');
    return until(input.signal);
  });
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++)
    await assert.rejects(
      (
        await f.ask(undefined, async () => {
          throw new Error('Synthetic reset');
        })
      ).answer,
    );
  await assert.rejects(f.prepare(), { code: SESSION_CODES.LIMIT });
});

async function stopped(
  f: Awaited<ReturnType<typeof seller>>,
  speak: (input: EngineInput) => Promise<void>,
) {
  const spoke = batchDeferred<void>();
  f.offers.generate(async (input) => {
    await speak(input);
    spoke.resolve();
    return until(input.signal);
  });
  const { target, answer } = await f.ask();
  await spoke.promise;
  assert.equal(f.stop(target, f.peer), true);
  return (await answer).value;
}

void test('delivered reasoning is billed as text', async (t) => {
  const f = await seller(t, true);
  const value = await stopped(f, async (input) => {
    await input.onReasoning?.('z'.repeat(50));
  });
  assert.equal(value.text, '');
  assert.equal('reasoning' in value && value.reasoning, 'z'.repeat(50));
  assert.equal(value.usage.outputTokens, 10);
});

void test('an estimate learns from complete answers of the same offer', async (t) => {
  const f = await seller(t, true);
  const estimate = createDeclaredEstimate();
  f.offers.live.estimate = estimate;
  const text = 'word '.repeat(100);
  const speak = async (input: EngineInput) => {
    await input.onText?.(text);
  };
  assert.equal((await stopped(f, speak)).usage.outputTokens, 100);
  estimate.learn(
    { messages: [{ role: 'user', content: text }] },
    { text },
    { inputTokens: 200, outputTokens: 125 },
  );
  assert.equal((await stopped(f, speak)).usage.outputTokens, 125);
});

void test('a stopped answer never bills more tokens than asked for', async (t) => {
  const f = await seller(t, true);
  const value = await stopped(f, async (input) => {
    await input.onText?.('x'.repeat(4000));
    input.onRunningUsage?.({ inputTokens: 1_000_000, outputTokens: 5000 });
  });
  assert.equal(value.usage.outputTokens, 1000);
  assert.ok(value.usage.inputTokens < 100);
  assert.equal(value.finishReason, ENGINE_DONE_REASONS.STOP);
});
