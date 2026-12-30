import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { record } from '@gyblos/gateway/contract';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { asMap } from '../support/gateway';
import { managedTransport } from '../support/gateway-buyer-transport';
import { paidInput } from '../support/gateway-managed';
import {
  contextTokens,
  launch,
  modelId,
  qwenBase,
  tokenizer,
} from './channel-qwen-engine';

const vllm = process.env.GYBLOS_LAB_VLLM_PORT;
const engines = vllm === undefined ? ['ollama', 'llama.cpp'] : ['vllm'];

async function local(t: TestContext, name: string) {
  const ollama = name === 'ollama';
  if (name !== 'vllm') await launch(t, ollama, { slots: 1, timeoutMs: 280000 });
  const port =
    name === 'vllm' ? Number(vllm) : Number(new URL(qwenBase(ollama)).port);
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  return {
    base: 'http://127.0.0.1:' + port + (ollama ? '' : '/v1'),
    served: name === 'vllm' ? 'Qwen3-0.6B' : modelId,
    contextTokens,
    buyerMeter: await tokenizer(),
    sellerMeter: await tokenizer(),
  };
}

function expected(usage: unknown, tokens: number) {
  assert.ok(record(usage));
  assert.equal(usage.prompt_tokens, tokens);
  const completion = usage.completion_tokens;
  assert.ok(
    typeof completion === 'number' && completion > 0 && completion <= 8,
  );
  const net = BigInt(tokens + 2 * completion);
  return {
    channel: (net * 104n + 99n) / 100n,
    credits: Number((net * 1000n + 944n) / 945n),
  };
}

function streamUsage(events: string) {
  const frames: unknown[] = [];
  for (const line of events.split('\n')) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
    const event: unknown = JSON.parse(line.slice(6));
    assert.ok(record(event));
    if (event.usage) frames.push(event.usage);
  }
  assert.equal(frames.length, 1);
  return frames[0];
}

async function snapshot() {
  const sessions = await inspectBatchPool(batchPoolPathsIn(process.env));
  assert.equal(sessions.length, 1);
  const state = sessions[0]?.stored?.snapshot;
  assert.ok(state?.channelId);
  assert.equal(state.reservedAtomic, '0');
  assert.ok(BigInt(state.cumulativeAtomic) > 0n);
  return state;
}

for (const name of engines)
  for (const mode of ['iroh', 'https', 'both'] as const)
    void test(
      'two Gateway keys share a signed channel via ' + mode + ' using ' + name,
      { timeout: 270000 },
      async (t) => {
        const engine = await local(t, name);
        const { gateway, sent, generationCount, verifyTransport } =
          await managedTransport(
            t,
            mode,
            name === 'ollama' ? 'ollama' : 'openai',
            engine,
          );
        const firstKey = await gateway.spend();
        const secondKey = await gateway.spend();
        const messages = [
          { role: FREE_CHAT_ROLES.USER, content: 'Say only blue.' },
        ];
        const input = { ...paidInput, messages, max_tokens: 8 };
        assert.equal(sent(), 0);
        const first = await gateway.post(firstKey, input);
        assert.equal(first.status, 200);
        const reply = await asMap(first);
        assert.equal(reply.gyblos_payment, undefined);
        const tokens = engine.buyerMeter.chat(input.messages);
        const a = expected(reply.usage, tokens);
        const before = await snapshot();
        assert.equal(BigInt(before.cumulativeAtomic), a.channel);
        const second = await gateway.post(secondKey, {
          ...input,
          stream: true,
          stream_options: { include_usage: true },
        });
        assert.equal(second.status, 200);
        assert.match(
          second.headers.get('content-type') ?? '',
          /^text\/event-stream/,
        );
        const events = await second.text();
        assert.ok(events.includes('[DONE]'));
        assert.ok(!events.includes('gyblos_payment'));
        assert.ok(!events.includes('"error"'));
        const after = await snapshot();
        assert.equal(after.channelId, before.channelId);
        const b = expected(streamUsage(events), tokens);
        assert.equal(BigInt(after.cumulativeAtomic), a.channel + b.channel);
        const captures = (await gateway.entries()).filter(
          (entry) => entry.kind === 'capture',
        );
        assert.deepEqual(
          captures.map((row) => row.amountMicros).sort(),
          [a.credits, b.credits].sort(),
        );
        assert.equal((await gateway.balance()).heldMicros, 0);
        assert.equal(sent(), 1);
        assert.equal(generationCount(), 2);
        verifyTransport();
        t.diagnostic(
          'atomic ' +
            before.cumulativeAtomic +
            ' then ' +
            after.cumulativeAtomic,
        );
      },
    );
