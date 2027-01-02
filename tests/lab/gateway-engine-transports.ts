import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { record } from '@gyblos/gateway/contract';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { batchDeferred } from '../support/batch-deferred';
import { asMap } from '../support/gateway';
import { managedTransport } from '../support/gateway-buyer-transport';
import {
  guestAccount,
  paidInput,
  summaryPath,
} from '../support/gateway-managed';
import {
  contextTokens,
  launch,
  modelId,
  qwenBase,
  tokenizer,
} from './channel-qwen-engine';

const vllm = process.env.GYBLOS_LAB_VLLM_PORT;
const engines = vllm === undefined ? ['ollama', 'llama.cpp'] : ['vllm'];

async function local(t: TestContext, name: string, slots = 1) {
  const ollama = name === 'ollama';
  if (name !== 'vllm') await launch(t, ollama, { slots, timeoutMs: 280000 });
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

type Managed = Awaited<ReturnType<typeof managedTransport>>['gateway'];
async function verifyAccount(
  gateway: Managed,
  account: string,
  receipts: { id: string; keyId: string; credits: number; owner: string }[],
) {
  const own = receipts.filter((item) => item.owner === account);
  const { recent } = await asMap(
    await gateway.request(summaryPath, undefined, account),
  );
  assert.ok(Array.isArray(recent));
  assert.equal(recent.length, own.length);
  const activity: unknown[] = recent;
  const captures = (await gateway.entries(account)).filter(
    (row) => row.kind === 'capture',
  );
  assert.equal(captures.length, own.length);
  for (const { id, keyId, credits } of own) {
    const event = activity.filter(record).find((row) => row.id === id);
    assert.equal(event?.keyId, keyId);
    assert.equal(event?.costMicros, credits);
    assert.equal(event?.status, 'ok');
    assert.equal(captures.find((row) => row.ref === id)?.amountMicros, credits);
  }
  assert.equal((await gateway.balance(account)).heldMicros, 0);
}

async function simultaneous(gateway: Managed, width: number) {
  const accounts = [gateway.cookie, await guestAccount(gateway)];
  const keys = [];
  for (const owner of accounts)
    for (let i = 0; i < width / 2; i++)
      keys.push({ ...(await gateway.issue(true, owner)), owner });
  return { accounts, keys };
}

for (const name of engines)
  for (const mode of ['iroh', 'https', 'both'] as const)
    void test(
      'two accounts overlap on one signed channel via ' +
        mode +
        ' using ' +
        name,
      { timeout: 270000 },
      async (t) => {
        const width = mode === 'both' && name !== 'vllm' ? 4 : 2;
        const engine = await local(t, name, width);
        const gate = batchDeferred<void>();
        let entries = 0;
        let timedOut = false;
        const { gateway, sent, generationCount, verifyTransport } =
          await managedTransport(
            t,
            mode,
            name === 'ollama' ? 'ollama' : 'openai',
            engine,
            {
              width,
              enter() {
                entries++;
                if (entries === width) gate.resolve();
                return gate.promise;
              },
            },
          );
        const { accounts, keys } = await simultaneous(gateway, width);
        const messages = [
          { role: FREE_CHAT_ROLES.USER, content: 'Name a primary color.' },
        ];
        const tokens = engine.buyerMeter.chat(messages);
        const deadline = setTimeout(() => {
          timedOut = true;
          gate.resolve();
        }, 30000);
        const calls = keys.map(async ({ secret, owner, id: keyId }, index) => {
          const reply = await gateway.post(secret, {
            ...paidInput,
            messages,
            max_tokens: 8 - index,
          });
          assert.equal(reply.status, 200);
          const id = reply.headers.get('x-request-id');
          assert.ok(id);
          const charge = expected((await asMap(reply)).usage, tokens);
          return { ...charge, owner, keyId, id };
        });
        try {
          const bills = await Promise.all(calls);
          assert.equal(
            timedOut,
            false,
            'all calls must enter the engine before release',
          );
          assert.equal(new Set(bills.map((item) => item.id)).size, width);
          const after = await snapshot();
          assert.equal(
            BigInt(after.cumulativeAtomic),
            bills.reduce((sum, item) => sum + item.channel, 0n),
          );
          for (const account of accounts)
            await verifyAccount(gateway, account, bills);
          assert.equal(
            (await inspectBatchPool(batchPoolPathsIn(process.env)))[0]?.stored
              ?.blockWindow,
            width,
          );
          assert.equal(entries, width);
          assert.equal(sent(), 1);
          assert.equal(generationCount(), width);
          verifyTransport();
          t.diagnostic(
            'overlap ' + width + ' approved ' + after.cumulativeAtomic,
          );
        } finally {
          clearTimeout(deadline);
          gate.resolve();
          await Promise.allSettled(calls);
        }
      },
    );
