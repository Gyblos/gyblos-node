import assert from 'node:assert/strict';
import test from 'node:test';

import { sessionMeter } from '@gyblos/buyer/session-meters';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { recountedMeter } from '@gyblos/node/free-meter';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
} from './support/batch-block-product';
import { batchConversation } from './support/batch-conversation';
import {
  DECLARED,
  declaredSeller,
  input,
} from './support/batch-declared-seller';
import { multisellerLoopback } from './support/multiseller-session';

void test('a paid execution recounts with the meter selected for its quote model', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const wrong = {
    input: () => 999999,
    chat: () => 999999,
    count: () => 999999,
  };
  const models: string[] = [];
  const buyer = createBuyerSessionManager({
    ...f.wire,
    policy: {
      depositAtomic: f.rig.terms.depositAtomic,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: f.rig.terms.withdrawDelaySeconds,
    },
    inspect: f.inspect,
    backend: async () => ({
      inspect: f.inspect,
      create: async () => f.rig.buyer,
      observe: f.rig.sellerOptions.observe,
    }),
    destination: () => f.wire.destination,
    meter: wrong,
    meterFor: (modelId) => {
      models.push(modelId);
      return f.meter;
    },
    now: f.rig.now,
    unresolved: async () => false,
    verify: async () => undefined,
  });
  t.after(() => buyer.close());
  const result = await buyer.execute(
    await f.quote(1),
    f.offers.input,
    AbortSignal.timeout(3000),
  );
  assert.equal(result.value.text, 'ok!');
  assert.ok(models.length > 0);
  assert.deepEqual([...new Set(models)], [MODEL_IDS.QWEN3_0_6B]);
});

void test('a paid execution without any meter source fails before financial construction', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  let creates = 0;
  const invalid = Reflect.apply(createBuyerSessionManager, undefined, [
    {
      ...f.wire,
      policy: {
        depositAtomic: f.rig.terms.depositAtomic,
        lifetimeMs: 3600000,
        withdrawDelaySeconds: f.rig.terms.withdrawDelaySeconds,
      },
      inspect: f.inspect,
      backend: async () => ({
        inspect: f.inspect,
        create: async () => {
          creates++;
          return f.rig.buyer;
        },
        observe: f.rig.sellerOptions.observe,
      }),
      destination: () => f.wire.destination,
      meter: undefined,
      meterFor: undefined,
      now: f.rig.now,
      unresolved: async () => false,
      verify: async () => undefined,
    },
  ]);
  const buyer: ReturnType<typeof createBuyerSessionManager> = invalid;
  t.after(() => buyer.close());
  await assert.rejects(
    buyer.execute(await f.quote(1), f.offers.input, AbortSignal.timeout(3000)),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.equal(creates, 0);
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '0');
});

void test('a declared execution does not load a tokenizer profile', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  declaredSeller(4)(f.offers);
  const selection = {
    ...f.offers.base.selection,
    modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  };
  const model = { ...f.offers.base.model, name: 'synthetic-declared' };
  f.offers.live.selection = selection;
  f.offers.live.model = model;
  f.offers.live.offer = {
    ...f.offers.live.offer,
    modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  };
  let loads = 0;
  const load = sessionMeter('10000', {
    meter: async () => {
      loads++;
      return f.meter;
    },
  });
  const buyer = createBuyerSessionManager({
    ...f.wire,
    policy: {
      depositAtomic: f.rig.terms.depositAtomic,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: f.rig.terms.withdrawDelaySeconds,
    },
    inspect: f.inspect,
    backend: async () => ({
      inspect: f.inspect,
      create: async () => f.rig.buyer,
      observe: f.rig.sellerOptions.observe,
    }),
    destination: () => f.wire.destination,
    meterFor: load.meterFor,
    now: f.rig.now,
    unresolved: async () => false,
    verify: async () => undefined,
  });
  t.after(() => buyer.close());
  const quote = await f.quote(1, { ...DECLARED, selection, model });
  const result = await buyer.execute(
    quote,
    input(f.offers),
    AbortSignal.timeout(3000),
  );
  assert.equal(result.value.text, 'hola mundo');
  assert.equal(loads, 0);
});

void test('an unprepared recount profile fails before the paid request', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const selection = {
    ...f.offers.base.selection,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  const model = { ...f.offers.base.model, name: 'synthetic-qwen36' };
  f.offers.live.selection = selection;
  f.offers.live.model = model;
  f.offers.live.offer = {
    ...f.offers.live.offer,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  let loads = 0;
  const load = sessionMeter('10000', {
    meter: async () => {
      loads++;
      return f.meter;
    },
  });
  const buyer = createBuyerSessionManager({
    ...f.wire,
    policy: {
      depositAtomic: f.rig.terms.depositAtomic,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: f.rig.terms.withdrawDelaySeconds,
    },
    inspect: f.inspect,
    backend: async () => ({
      inspect: f.inspect,
      create: async () => f.rig.buyer,
      observe: f.rig.sellerOptions.observe,
    }),
    destination: () => f.wire.destination,
    meterFor: load.meterFor,
    now: f.rig.now,
    unresolved: async () => false,
    verify: async () => undefined,
  });
  t.after(() => buyer.close());
  const quote = await f.quote(1, { selection, model });
  await assert.rejects(
    buyer.execute(quote, f.offers.input, AbortSignal.timeout(3000)),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.equal(loads, 0);
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '0');
});

void test('an unprepared recount profile refuses channel preparation before any deposit', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  let loads = 0;
  const load = sessionMeter('10000', {
    meter: async () => {
      loads++;
      return f.options.meter;
    },
  });
  const buyer = createBuyerSessionPool({
    ...f.options,
    meter: undefined,
    meterFor: load.meterFor,
    openingSupportsBlocks: true,
  });
  t.after(buyer.close);
  await assert.rejects(
    buyer.prepare(await f.offers[0]!.quote(1), AbortSignal.timeout(3000)),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.equal(loads, 0);
  assert.equal(f.prepared(), 0);
  assert.deepEqual(await inspectBatchPool(f.paths), []);
});

void test('a first recount profile without certified prefixes opens a whole-response channel', async (t) => {
  const qwen36Meter: ChatTokenizer = {
    input: () => 3,
    chat: () => 3,
    count: (text) => text.length + 1,
  };
  const f = await batchConversation(qwen36Meter, undefined, true);
  t.after(f.close);
  const selection = {
    ...f.offers.base.selection,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  const model = { ...f.offers.base.model, name: 'synthetic-qwen36' };
  f.offers.live.selection = selection;
  f.offers.live.model = model;
  f.offers.live.offer = {
    ...f.offers.live.offer,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  const buyer = createBuyerSessionManager({
    ...f.wire,
    policy: {
      depositAtomic: f.rig.terms.depositAtomic,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: f.rig.terms.withdrawDelaySeconds,
    },
    inspect: f.inspect,
    backend: async () => ({
      inspect: f.inspect,
      create: async () => f.rig.buyer,
      observe: f.rig.sellerOptions.observe,
    }),
    destination: () => f.wire.destination,
    meter: blockTestMeter,
    meterFor: (modelId) =>
      modelId === MODEL_IDS.QWEN3_6_35B_A3B ? qwen36Meter : blockTestMeter,
    now: f.rig.now,
    unresolved: async () => false,
    verify: async () => undefined,
  });
  t.after(() => buyer.close());
  const quote = await f.quote(1, { selection, model });
  const result = await buyer.execute(
    quote,
    f.offers.input,
    AbortSignal.timeout(3000),
  );
  assert.equal(result.value.text, 'ok!');
});

void test('a recount profile without certified prefixes uses whole responses on a checkpointing channel', async (t) => {
  const qwen36Meter: ChatTokenizer = {
    input: () => 3,
    chat: () => 3,
    count: (text) => text.length + 1,
  };
  const f = await blockProduct({
    perConnection: true,
    meterFor: (modelId) =>
      modelId === MODEL_IDS.QWEN3_6_35B_A3B ? qwen36Meter : blockTestMeter,
  });
  t.after(f.close);
  const signal = AbortSignal.timeout(3000);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, signal);
  const selection = {
    ...f.offers.base.selection,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  const model = { ...f.offers.base.model, name: 'synthetic-qwen36' };
  f.offers.live.selection = selection;
  f.offers.live.model = model;
  f.offers.live.offer = {
    ...f.offers.live.offer,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  f.offers.live.meter = recountedMeter(qwen36Meter);
  const quote = await f.offers.quote(2, { selection, model });
  const value = await f.buyer.execute(quote, f.offers.input, signal);
  assert.equal(value.text, BLOCK_TEXT);
});

async function qwen36Product(options: { halt?: AbortSignal } = {}) {
  const meter: ChatTokenizer = {
    input: () => 3,
    chat: () => 3,
    count: (text) => text.length,
  };
  const { halt } = options;
  const f = await blockProduct({
    blocks: false,
    depositAtomic: '100000',
    meterFor: () => meter,
    ...(halt ? { stopping: () => ({ halt, cut: () => {} }) } : {}),
  });
  const { live, base } = f.offers;
  const selection = {
    ...base.selection,
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
  };
  live.selection = selection;
  live.offer = { ...live.offer, modelId: selection.modelId };
  live.meter = recountedMeter(meter);
  return { f, selection };
}

void test('a recount profile without certified prefixes delivers a long answer whole', async (t) => {
  const { f, selection } = await qwen36Product();
  t.after(f.close);
  const text = 'a word '.repeat(1000);
  f.offers.generate(async (input) => {
    await input.onText?.(text);
    return {
      text,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const limits = { maxTokens: 8192, maxAtomic: '100000' };
  const quote = await f.offers.quote(1, { selection, ...limits });
  const { messages } = f.offers.input;
  const answer = await f.buyer.execute(quote, {
    messages,
    maxTokens: limits.maxTokens,
  });
  assert.equal(answer.text, text);
  assert.deepEqual(answer.usage, { inputTokens: 3, outputTokens: text.length });
});

void test('a stopped answer of a recount profile without certified prefixes pays its recounted text', async (t) => {
  const halt = new AbortController();
  const { f, selection } = await qwen36Product({ halt: halt.signal });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('part');
    halt.abort();
    return new Promise<never>((_resolve, reject) => {
      input.signal?.addEventListener('abort', () => reject(new Error()), {
        once: true,
      });
    });
  });
  const answer = await f.buyer.execute(
    await f.offers.quote(1, { selection }),
    f.offers.input,
    undefined,
    async () => {},
  );
  assert.equal(answer.text, 'part');
  assert.deepEqual(answer.usage, { inputTokens: 3, outputTokens: 4 });
  const paid = f.f.buyer.snapshot();
  assert.notEqual(paid.cumulativeAtomic, '0');
  assert.equal(paid.reservedAtomic, '0');
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, paid.cumulativeAtomic);
});
