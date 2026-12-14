import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { recountedMeter } from '@gyblos/node/free-meter';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { EngineResult } from '@gyblos/protocol/engine';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import {
  TOOL_CALLS_DONE,
  TOOL_CHOICES,
  TOOL_ROLE,
} from '@gyblos/protocol/tools';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';

const CALL = { id: 'synthetic-call', name: 'get_time', arguments: '{}' };
const INPUT: InferenceBuildInput = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'synthetic input' }],
  maxTokens: 10,
  tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
  toolChoice: TOOL_CHOICES.AUTO,
};
const usage = (outputTokens: number) => ({
  inputTokens: 2,
  outputTokens,
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
});

void test('tool requests use whole response before and after checkpointed text requests', async (t) => {
  const toolMeter = {
    ...blockTestMeter,
    output: (text: string) => text.length + 15,
  };
  const f = await blockProduct({
    meter: toolMeter,
    blockTargetTokens: 64,
    perConnection: true,
    depositAtomic: '4000',
  });
  t.after(f.close);
  f.offers.live.meter = recountedMeter(toolMeter);
  f.offers.live.engine.supportsTools = () => true;
  const toolResult = async (): Promise<EngineResult> => ({
    text: '',
    toolCalls: [CALL],
    finishReason: TOOL_CALLS_DONE,
    usage: usage(15),
  });
  const textInput = {
    messages: INPUT.messages,
    maxTokens: 120,
  };
  const toolInput = { ...INPUT, maxTokens: 120 };
  const quote = (index: number) =>
    f.offers.quote(index, { maxTokens: 120, maxAtomic: '1000' });
  const useTextEngine = () => {
    configureBlockEngine(f.offers);
    f.offers.live.meter = recountedMeter(toolMeter);
  };
  const blocks = t.mock.method(f.f.buyer, 'beginBlocks');
  f.offers.generate(toolResult);
  const firstTools = await f.buyer.execute(await quote(1), toolInput);
  assert.deepEqual(firstTools.toolCalls, [CALL]);
  assert.equal(blocks.mock.callCount(), 0);
  const channelId = f.f.buyer.snapshot().channelId;
  useTextEngine();
  const text = await f.buyer.execute(await quote(2), textInput);
  assert.equal(text.text, BLOCK_TEXT);
  assert.equal(blocks.mock.callCount(), 1);
  f.offers.generate(toolResult);
  const toolsAgain = await f.buyer.execute(await quote(3), toolInput);
  assert.deepEqual(toolsAgain.toolCalls, [CALL]);
  assert.equal(blocks.mock.callCount(), 1);
  useTextEngine();
  const none = await f.buyer.execute(await quote(4), {
    ...toolInput,
    toolChoice: TOOL_CHOICES.NONE,
  });
  assert.equal(none.text, BLOCK_TEXT);
  assert.equal(blocks.mock.callCount(), 2);
  assert.equal(f.f.buyer.snapshot().channelId, channelId);
});

void test('tool choice variants and input-byte length choose the execution protocol', async (t) => {
  const toolMeter = {
    ...blockTestMeter,
    output: (text: string) => text.length + 15,
  };
  const f = await blockProduct({
    meter: toolMeter,
    blockTargetTokens: 64,
    perConnection: true,
    depositAtomic: '5000',
  });
  t.after(f.close);
  f.offers.live.meter = recountedMeter(toolMeter);
  f.offers.live.engine.supportsTools = () => true;
  const toolResult = async (): Promise<EngineResult> => ({
    text: '',
    toolCalls: [CALL],
    finishReason: TOOL_CALLS_DONE,
    usage: usage(15),
  });
  const blocks = t.mock.method(f.f.buyer, 'beginBlocks');
  const cases: readonly { input: InferenceBuildInput; text: boolean }[] = [
    {
      input: { ...INPUT, maxTokens: 120, toolChoice: TOOL_CHOICES.REQUIRED },
      text: false,
    },
    {
      input: { ...INPUT, maxTokens: 120, toolChoice: { name: 'get_time' } },
      text: false,
    },
    {
      input: {
        messages: [
          ...INPUT.messages,
          { role: FREE_CHAT_ROLES.ASSISTANT, content: '', toolCalls: [CALL] },
          { role: TOOL_ROLE, content: '12:00', toolCallId: CALL.id },
        ],
        maxTokens: 120,
      },
      text: true,
    },
    {
      input: {
        ...INPUT,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'x'.repeat(65537) }],
        maxTokens: 120,
      },
      text: false,
    },
  ];
  for (const [index, current] of cases.entries()) {
    if (current.text) configureBlockEngine(f.offers);
    else f.offers.generate(toolResult);
    f.offers.live.meter = recountedMeter(toolMeter);
    const before = blocks.mock.callCount();
    const value = await f.buyer.execute(
      await f.offers.quote(index + 1, { maxTokens: 120, maxAtomic: '1000' }),
      current.input,
    );
    if (current.text) assert.equal(value.text, BLOCK_TEXT);
    else assert.deepEqual(value.toolCalls, [CALL]);
    assert.equal(blocks.mock.callCount() - before, current.text ? 1 : 0);
  }
});

void test('a channel opened by a tool request keeps checkpoints after the buyer host is restored', async (t) => {
  const toolMeter = {
    ...blockTestMeter,
    output: (text: string) => text.length + 15,
  };
  const f = await blockProduct({
    meter: toolMeter,
    blockTargetTokens: 64,
    perConnection: true,
    depositAtomic: '4000',
  });
  t.after(f.close);
  f.offers.live.meter = recountedMeter(toolMeter);
  f.offers.live.engine.supportsTools = () => true;
  f.offers.generate(async (): Promise<EngineResult> => ({
    text: '',
    toolCalls: [CALL],
    finishReason: TOOL_CALLS_DONE,
    usage: usage(15),
  }));
  await f.buyer.execute(
    await f.offers.quote(1, { maxTokens: 120, maxAtomic: '1000' }),
    { ...INPUT, maxTokens: 120 },
  );
  await f.buyer.disconnect();
  await f.buyer.settled();
  const restored = createBuyerBatchSession({
    ...f.wire,
    terms: f.f.terms,
    buyer: f.f.buyer,
    meter: toolMeter,
    now: f.f.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.f.sellerOptions.observe,
  });
  t.after(async () => {
    await restored.disconnect();
    await restored.settled();
  });
  configureBlockEngine(f.offers);
  f.offers.live.meter = recountedMeter(toolMeter);
  const blocks = t.mock.method(f.f.buyer, 'beginBlocks');
  const value = await restored.execute(
    await f.offers.quote(2, { maxTokens: 120, maxAtomic: '1000' }),
    {
      messages: INPUT.messages,
      maxTokens: 120,
    },
  );
  assert.equal(value.text, BLOCK_TEXT);
  assert.equal(blocks.mock.callCount(), 1);
});

void test('a long callable-tool request is charged by whole response on a checkpointing seller', async (t) => {
  const toolMeter = {
    ...blockTestMeter,
    output: (text: string) => text.length + 15,
  };
  const f = await blockProduct({
    meter: toolMeter,
    perConnection: true,
    depositAtomic: '3000',
  });
  t.after(f.close);
  f.offers.live.meter = recountedMeter(toolMeter);
  f.offers.live.engine.supportsTools = () => true;
  f.offers.generate(async () => ({
    text: '',
    toolCalls: [CALL],
    finishReason: TOOL_CALLS_DONE,
    usage: usage(15),
  }));
  const blocks = t.mock.method(f.f.buyer, 'beginBlocks');
  const value = await f.buyer.execute(
    await f.offers.quote(1, { maxTokens: 129, maxAtomic: '1200' }),
    { ...INPUT, maxTokens: 129 },
  );
  assert.deepEqual(value.toolCalls, [CALL]);
  assert.equal(f.offers.generations(), 1);
  assert.equal(blocks.mock.callCount(), 0);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '136');
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '136');
});
