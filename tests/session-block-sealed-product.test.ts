import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { recountedMeter } from '@gyblos/node/free-meter';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { TOOL_CALLS_DONE, TOOL_CHOICES } from '@gyblos/protocol/tools';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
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

void test('an answer that ends in a tool call is recounted before the buyer pays it', async (t) => {
  const toolMeter = {
    ...blockTestMeter,
    output: (text: string) => text.length + 3,
  };
  let paidAtRecount: string | undefined;
  const f = await blockProduct({
    perConnection: true,
    meter: {
      ...toolMeter,
      output: (text) => {
        paidAtRecount = f.f.buyer.snapshot().cumulativeAtomic;
        return toolMeter.output(text);
      },
    },
  });
  t.after(f.close);
  f.offers.live.meter = recountedMeter(toolMeter);
  f.offers.live.engine.supportsTools = () => true;
  f.offers.generate(async (input) => {
    await input.onText?.('aa ');
    return {
      text: 'aa ',
      toolCalls: [CALL],
      finishReason: TOOL_CALLS_DONE,
      usage: usage(6),
    };
  });
  const chunks: string[] = [];
  const value = await f.buyer.execute(
    await f.offers.quote(1),
    INPUT,
    undefined,
    async (text) => {
      chunks.push(text);
    },
  );
  assert.deepEqual(value.toolCalls, [CALL]);
  assert.equal(paidAtRecount, '0');
  assert.deepEqual(chunks, ['aa ']);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '64');
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '64');
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
});

void test('an overstated final count is paid, fails as unverified and leaves the channel usable', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  f.offers.live.meter = recountedMeter({
    ...blockTestMeter,
    count: (text) => text.length + 1,
  });
  const chunks: string[] = [];
  await assert.rejects(
    f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
      undefined,
      async (text) => {
        chunks.push(text);
      },
    ),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.ok(!chunks.includes('cc'));
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '88');
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  f.offers.live.meter = recountedMeter(blockTestMeter);
  const value = await f.buyer.execute(await f.offers.quote(2), f.offers.input);
  assert.equal(value.text, BLOCK_TEXT);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '168');
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('a crash after the sealed payment recovers its voucher once and never reveals the block', async (t) => {
  const counted: string[] = [];
  const f = await blockProduct({
    meter: {
      ...blockTestMeter,
      count: (text) => {
        counted.push(text);
        return text.length;
      },
    },
  });
  t.after(f.close);
  const original = f.f.seller().acceptBlock.bind(f.f.seller());
  t.mock.method(
    f.f.seller(),
    'acceptBlock',
    async (...args: Parameters<typeof original>) => {
      await original(...args);
      if (args[0].terminal) throw new Error('Synthetic crash before reveal');
    },
  );
  const chunks: string[] = [];
  await assert.rejects(
    f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
      undefined,
      async (text) => {
        chunks.push(text);
      },
    ),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.deepEqual(chunks, ['aa ', 'bb ']);
  assert.ok(!counted.some((text) => text.includes('cc')));
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '80');
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '80');
  assert.equal(await f.buyer.recoverApproval(), true);
  assert.equal(await f.buyer.recoverApproval(), false);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '80');
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  t.mock.restoreAll();
  await f.buyer.execute(await f.offers.quote(2), f.offers.input);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '160');
  assert.equal(f.offers.generations(), 2);
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('a paid final block is still revealed when the deadline and the channel expire during its acceptance', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  const original = f.f.seller().acceptBlock.bind(f.f.seller());
  t.mock.method(
    f.f.seller(),
    'acceptBlock',
    async (...args: Parameters<typeof original>) => {
      await original(...args);
      if (args[0].terminal) f.f.time(f.f.terms.expiresAt + 1);
    },
  );
  const value = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(value.text, BLOCK_TEXT);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '80');
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
});

void test('a paid final block that fails its reveal is charged to the delegated key', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  f.offers.live.meter = recountedMeter({
    ...blockTestMeter,
    count: (text) => text.length + 1,
  });
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: f.f.terms.network,
      mint: f.f.terms.mint,
      payer: f.f.terms.buyer,
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic tools', '100000');
  const op = keys.operation(key.id);
  const quote = await f.offers.quote(1);
  await reserveApiKey(op, quote);
  await assert.rejects(
    executeApiKeySession(op, quote.offer.nodeId, () =>
      f.buyer.execute(quote, f.offers.input),
    ),
    { code: SESSION_CODES.UNVERIFIED },
  );
  const snapshot = await keys.snapshot();
  assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
  assert.equal(snapshot.keys[0]?.approvedAtomic, '88');
  assert.equal(snapshot.blocked, false);
});

void test('a short final answer checkpoints its certified prefix before the sealed tail', async (t) => {
  const text = 'aa bb cc d';
  const f = await blockProduct({ blockTargetTokens: 64 });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.(text);
    return {
      text,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: usage(text.length),
    };
  });
  const original = f.f.seller().checkpoint.bind(f.f.seller());
  const checkpoints: boolean[] = [];
  t.mock.method(
    f.f.seller(),
    'checkpoint',
    async (intent: Parameters<typeof original>[0]) => {
      checkpoints.push(intent.terminal);
      return original(intent);
    },
  );
  const value = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(value.text, text);
  assert.deepEqual(checkpoints, [false, true]);
});

for (const outputTokens of [15, 100]) {
  void test(`an uncertified ${outputTokens}-token tool call is charged by whole response`, async (t) => {
    const toolMeter = {
      ...blockTestMeter,
      output: (text: string) => text.length + outputTokens,
    };
    const f = await blockProduct({
      meter: toolMeter,
      blockTargetTokens: 64,
      perConnection: true,
    });
    t.after(f.close);
    f.offers.live.meter = recountedMeter(toolMeter);
    f.offers.live.engine.supportsTools = () => true;
    f.offers.generate(async () => ({
      text: '',
      toolCalls: [CALL],
      finishReason: TOOL_CALLS_DONE,
      usage: usage(outputTokens),
    }));
    const original = f.f.seller().checkpoint.bind(f.f.seller());
    const checkpoints: boolean[] = [];
    t.mock.method(
      f.f.seller(),
      'checkpoint',
      async (intent: Parameters<typeof original>[0]) => {
        checkpoints.push(intent.terminal);
        return original(intent);
      },
    );
    const value = await f.buyer.execute(
      await f.offers.quote(1, { maxTokens: 120, maxAtomic: '1000' }),
      { ...INPUT, maxTokens: 120 },
    );
    assert.deepEqual(value.toolCalls, [CALL]);
    const paid = String(8 * (2 + outputTokens));
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, paid);
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, paid);
    assert.deepEqual(checkpoints, []);
  });
}

void test('a later final answer ending in a long unbroken run checkpoints its certified prefix first', async (t) => {
  const text = `${'a '.repeat(40)}${'c '.repeat(20)}https://example.com/${'x'.repeat(10)}`;
  const f = await blockProduct({
    blockTargetTokens: 64,
    depositAtomic: '2000',
  });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.(text);
    return {
      text,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: usage(text.length),
    };
  });
  const original = f.f.seller().checkpoint.bind(f.f.seller());
  const checkpoints: Array<[number, boolean]> = [];
  t.mock.method(
    f.f.seller(),
    'checkpoint',
    async (intent: Parameters<typeof original>[0]) => {
      checkpoints.push([intent.usage.outputTokens, intent.terminal]);
      return original(intent);
    },
  );
  const value = await f.buyer.execute(
    await f.offers.quote(1, { maxTokens: 200, maxAtomic: '2000' }),
    { ...f.offers.input, maxTokens: 200 },
  );
  assert.equal(value.text, text);
  assert.deepEqual(checkpoints, [
    [65, false],
    [119, false],
    [text.length, true],
  ]);
});
