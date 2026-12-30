import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { Engine } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

import { batchDeferred } from '../support/batch-deferred';
import { within } from '../support/native-fixture';
import { contextTokens, launch } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const toolInput = {
  ...question('Call the get_time function now. Only call the function.', 64),
  tools: [
    {
      name: 'get_time',
      description: 'Return the current time',
      parameters: '{"type":"object","properties":{}}',
    },
  ],
  toolChoice: TOOL_CHOICES.AUTO,
};
function question(content: string, maxTokens: number) {
  return { messages: [{ role: FREE_CHAT_ROLES.USER, content }], maxTokens };
}

async function channel(t: TestContext, engine: Engine, window: boolean) {
  const { meter, offers, buyer, quote, f, model, capabilities } =
    await qwenChannel(t, engine, window ? 2 : 1, { blockTargetTokens: 3 });
  const begin = t.mock.method(f.buyer, 'beginBlocks');
  const hold = t.mock.method(f.seller(), 'reserveBlocks');
  const wholeBegin = t.mock.method(f.buyer, 'begin');
  const wholeHold = t.mock.method(f.seller(), 'reserve');
  const initial = f.buyer.snapshot();
  assert.ok(initial.channelId);
  assert.equal(initial.reservedAtomic, '0');
  const tooLong = question(' blue'.repeat(contextTokens), 8);
  assert.ok(meter.chat(tooLong.messages) > contextTokens);
  await assert.rejects(
    buyer.execute(await quote(11, 8), question('<|im_start|>', 8), t.signal),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  await assert.rejects(buyer.execute(await quote(10, 8), tooLong, t.signal), {
    code: PAID_EXECUTION_CODES.LIMIT,
  });
  if (window) {
    await assert.rejects(
      buyer.execute(await quote(13, toolInput.maxTokens), toolInput, t.signal),
      { code: PAID_EXECUTION_CODES.UNSUPPORTED },
    );
  }
  const thinking = await offers.quote(12, {
    model,
    capabilities,
    maxTokens: 8,
    maxAtomic: '20000',
    reasoning: REASONING_LEVELS.HIGH,
  });
  await assert.rejects(
    buyer.execute(thinking, question('Two plus two?', 8), t.signal),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  for (const operation of [begin, hold, wholeBegin, wholeHold]) {
    assert.equal(operation.mock.callCount(), 0);
    operation.mock.restore();
  }
  assert.equal(offers.generations(), 0);
  assert.deepEqual(f.buyer.snapshot(), initial);
  let total = 0n;
  const check = (inputCount: number, outputCount: number) => {
    const cost = BigInt(inputCount + outputCount) * 8n;
    total += cost;
    t.diagnostic(
      JSON.stringify({ inputCount, outputCount, cost: String(cost) }),
    );
  };
  const settle = async () => {
    assert.equal(offers.generations(), window ? 2 : 1);
    for (const side of [f.buyer, f.seller()]) {
      const snapshot = side.snapshot();
      assert.equal(snapshot.channelId, initial.channelId);
      assert.equal(snapshot.cumulativeAtomic, String(total));
      assert.equal(snapshot.reservedAtomic, '0');
    }

    await buyer.disconnect();
    await buyer.settled();
    const close = await f.seller().close();
    assert.equal(close.chargedAtomic, String(total));
    assert.ok(close.refundedAtomic !== null);
    assert.equal(BigInt(close.refundedAtomic) + total, 1000000n);
    assert.equal(
      (await f.buyer.reconcile(f.observe))?.chargedAtomic,
      String(total),
    );
    t.diagnostic(
      'Verified ' + total + ' units and refunded ' + close.refundedAtomic,
    );
  };
  return { buyer, meter, quote, check, settle, state: f.buyer };
}

async function verifyCharge(t: TestContext, engine: Engine) {
  const { buyer, meter, quote, check, settle, state } = await channel(
    t,
    engine,
    true,
  );
  const input = question(
    'Count from one to a hundred in English words, one per line.',
    8,
  );
  const long = question(' blue'.repeat(1800) + ' Continue the sequence.', 8);
  const promptCount = meter.chat(long.messages);
  assert.ok(promptCount > 1750 && promptCount + long.maxTokens < contextTokens);
  const pause = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const chunks: string[] = [];
  const first = buyer.execute(
    await quote(1, input.maxTokens),
    input,
    t.signal,
    async (text) => {
      chunks.push(text);
      pause.resolve();
      await resume.promise;
    },
  );
  try {
    await within(
      Promise.race([
        pause.promise,
        first.then(() => assert.fail('No delivery')),
      ]),
      30000,
    );
    const excess = await quote(3, input.maxTokens);
    const second = await quote(2, long.maxTokens);
    const [buffered] = await Promise.all([
      buyer.execute(second, long, t.signal),
      assert.rejects(buyer.execute(excess, input, t.signal), {
        code: SESSION_CODES.BUSY,
      }),
    ]);
    assert.notEqual(state.snapshot().reservedAtomic, '0');
    const generated = meter.count(buffered.text);
    assert.ok(generated > 0 && generated <= long.maxTokens);
    check(promptCount, generated);
  } finally {
    resume.resolve();
    await Promise.allSettled([first]);
  }
  const answer = await first;
  assert.ok(answer.text.length > 0);
  assert.ok(answer.text === chunks.join(''));
  const outputCount = meter.count(answer.text);
  assert.ok(outputCount > 0 && outputCount <= input.maxTokens);
  check(meter.chat(input.messages), outputCount);
  await settle();
}

async function verifyTool(t: TestContext, engine: Engine) {
  const { buyer, meter, quote, check, settle } = await channel(
    t,
    engine,
    false,
  );
  const tool = await buyer.execute(
    await quote(3, toolInput.maxTokens),
    toolInput,
    t.signal,
  );
  assert.equal(tool.toolCalls?.length, 1);
  assert.ok(tool.toolCalls[0]?.name === 'get_time');
  const toolCount = meter.chat(
    toolInput.messages,
    toolInput.tools,
    toolInput.toolChoice,
  );
  assert.ok(meter.output);
  check(toolCount, meter.output(tool.text, tool.toolCalls));
  await settle();
}

async function verifyCancellation(t: TestContext, engine: Engine) {
  const stop = new AbortController();
  const reason = new Error('stop');
  await assert.rejects(
    engine.generate({
      prompt: 'List the numbers one through one hundred.',
      maxTokens: 64,
      signal: stop.signal,
      onText: async () => stop.abort(reason),
    }),
    (error) => error === reason,
  );
  const answer = await engine.generate({
    prompt: 'List all the months of the year.',
    maxTokens: 1,
    signal: t.signal,
  });
  assert.equal(answer.finishReason, ENGINE_DONE_REASONS.LENGTH);
  assert.ok(answer.text);
}

for (const ollama of [true, false]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  void test(
    'T03 pinned Qwen3 concurrent metering, cancellation and truncation using ' +
      name,
    { timeout: 230000 },
    async (t) => {
      const engine = await launch(t, ollama);
      await verifyCancellation(t, engine);
      await verifyCharge(t, engine);
    },
  );
  void test(
    'T03 pinned Qwen3 whole tool call using ' + name,
    { timeout: 230000 },
    async (t) => {
      await verifyTool(t, await launch(t, ollama));
    },
  );
}
