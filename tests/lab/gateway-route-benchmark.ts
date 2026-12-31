import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { ChatTokenizer, Engine } from '@gyblos/protocol/engine';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { managedTransport } from '../support/gateway-buyer-transport';
import { paidInput } from '../support/gateway-managed';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { summarize, type Latency } from './channel-benchmark-stats';
import {
  benchmarkMessages,
  contextTokens,
  launch,
  modelId,
  qwenBase,
  tokenizer,
} from './channel-qwen-engine';
import {
  directFirstByTurn,
  measureRoute,
  takeBuyerTiming,
} from './gateway-route-sample';

const transports = ['iroh', 'https'] as const;
const input = {
  messages: benchmarkMessages,
  max_tokens: 32,
  stream: true,
  stream_options: { include_usage: true },
};

type Session = Awaited<ReturnType<typeof managedTransport>>;
async function paidRoute(
  session: Session,
  key: string | undefined,
  meter: ChatTokenizer,
  timings: DiagnosticTiming[],
  width?: number,
) {
  const sample = await measureRoute(
    () =>
      key
        ? session.gateway.post(key, { ...input, model: paidInput.model })
        : session.postBuyer(input),
    (text) => meter.count(text),
    undefined,
    width ? meter : undefined,
  );
  const timing = takeBuyerTiming(timings);
  return { sample, timing };
}

async function reconcile(
  session: Session,
  requests: number,
  expected: number,
  width?: number,
) {
  assert.equal(session.sent(), 1);
  assert.equal(session.generationCount(), requests);
  const entries = await inspectBatchPool(batchPoolPathsIn(process.env));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.stored?.blockWindow, width);
  const state = entries[0]?.stored?.snapshot;
  assert.ok(state?.channelId);
  assert.equal(state.reservedAtomic, '0');
  assert.equal(state.cumulativeAtomic, String(expected));
  return state.channelId;
}

for (const mode of transports)
  void test(
    'controlled buyer and Gateway first text timing over ' + mode,
    { timeout: 90000 },
    async (t) => {
      const timings: DiagnosticTiming[] = [];
      const session = await managedTransport(
        t,
        mode,
        'ollama',
        undefined,
        undefined,
        (row) => timings.push(row),
      );
      const key = await session.gateway.spend();
      assert.equal(session.sent(), 0);
      const first = await paidRoute(
        session,
        undefined,
        paidAcceptanceMeter,
        timings,
      );
      assert.equal(first.sample.tokens, 2);
      assert.equal(first.sample.inputTokens, 5);
      const channel = await reconcile(session, 1, 10);
      const next = await paidRoute(session, key, paidAcceptanceMeter, timings);
      assert.equal(next.sample.tokens, first.sample.tokens);
      assert.ok((await reconcile(session, 2, 20)) === channel);
      const captures = (await session.gateway.entries()).filter(
        (row) => row.kind === 'capture',
      );
      assert.deepEqual(
        captures.map((row) => row.amountMicros),
        [10],
      );
      session.verifyTransport();
    },
  );

async function direct(
  engine: Engine,
  meter: ChatTokenizer,
  signal: AbortSignal,
) {
  const inputTokens = meter.chat(input.messages);
  let first: number | undefined;
  let text = '';
  let fragment = '';
  const start = performance.now();
  const reply = await engine.generate({
    messages: input.messages,
    maxTokens: input.max_tokens,
    reasoning: REASONING_LEVELS.OFF,
    inputTokens,
    signal,
    async onText(chunk) {
      if (chunk) first ??= performance.now() - start;
      fragment ||= chunk;
      text += chunk;
    },
  });
  const end = performance.now() - start;
  assert.ok(first !== undefined && text === reply.text);
  const tokens = meter.count(text);
  assert.equal(tokens, input.max_tokens);
  return { first, end, tokens, firstChunkTokens: meter.count(fragment) };
}

const timeoutMs = 240000;
const vllm = process.env.GYBLOS_LAB_VLLM_PORT;
const engines =
  vllm === undefined ? (['ollama', 'llama.cpp'] as const) : (['vllm'] as const);
type EngineName = (typeof engines)[number];
async function local(t: TestContext, name: EngineName) {
  if (name === 'vllm') {
    const port = Number(vllm);
    assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
    const base = 'http://127.0.0.1:' + port + '/v1';
    const served = 'Qwen3-0.6B';
    const engine = createOpenAiEngine({
      base,
      model: served,
      contextTokens,
      recountable: true,
      thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
    });
    return { base, served, engine };
  }
  const ollama = name === 'ollama';
  const engine = await launch(t, ollama, { slots: 1, timeoutMs });
  return {
    base: qwenBase(ollama) + (ollama ? '' : '/v1'),
    served: modelId,
    engine,
  };
}

async function compare(
  t: TestContext,
  name: EngineName,
  mode: (typeof transports)[number],
  gateway: boolean,
  width?: number,
) {
  const { engine, base, served } = await local(t, name);
  const meter = await tokenizer();
  const inputTokens = meter.chat(input.messages);
  const net = inputTokens + input.max_tokens * 2;
  const atomic = Math.ceil((net * 104) / 100);
  const credits = Math.ceil((net * 1000) / 945);
  const timings: DiagnosticTiming[] = [];
  const session = await managedTransport(
    t,
    mode,
    name === 'ollama' ? 'ollama' : 'openai',
    {
      base,
      served,
      thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
      contextTokens,
      buyerMeter: meter,
      sellerMeter: await tokenizer(),
    },
    width ? { width, enter: async () => {} } : undefined,
    (timing) => timings.push(timing),
  );
  const key = gateway ? await session.gateway.spend() : undefined;
  const reference = () => direct(engine, meter, t.signal);
  const route = () => paidRoute(session, key, meter, timings, width);
  await reference();
  assert.equal(session.sent(), 0);
  let channel: string | undefined;
  const runs = [];
  for (const [round, directFirst] of directFirstByTurn.entries()) {
    const before = directFirst ? await reference() : undefined;
    const { sample, timing } = await route();
    const baseline = before ?? (await reference());
    assert.equal(sample.inputTokens, inputTokens);
    assert.equal(sample.tokens, baseline.tokens);
    if (width) assert.ok(sample.firstChunkTokens < sample.tokens);
    else assert.equal(sample.firstChunkTokens, sample.tokens);
    const id = await reconcile(session, round + 1, atomic * (round + 1), width);
    channel ??= id;
    assert.ok(id === channel);
    runs.push({ baseline, sample, timing, directFirst });
  }
  const captures = (await session.gateway.entries()).filter(
    (row) => row.kind === 'capture',
  );
  assert.equal(captures.length, gateway ? runs.length : 0);
  assert.equal(new Set(captures.map((row) => row.ref)).size, captures.length);
  for (const row of captures) assert.equal(row.amountMicros, credits);
  assert.equal((await session.gateway.balance()).heldMicros, 0);
  session.verifyTransport();
  const warm = runs.slice(1);
  const stats = (rows: Latency[]) =>
    summarize(
      rows.map((row) => [row]),
      1,
      input.max_tokens,
    );
  t.diagnostic(
    JSON.stringify({
      name,
      mode,
      gateway,
      window: width ?? null,
      inputTokens,
      outputTokens: input.max_tokens,
      opens: session.sent(),
      generations: session.generationCount(),
      approvedAtomic: atomic * runs.length,
      capturedMicros: credits * captures.length,
      warm: {
        direct: stats(warm.map(({ baseline }) => baseline)),
        route: stats(warm.map(({ sample }) => sample)),
      },
      turns: runs.map(({ baseline, sample, timing, directFirst }, index) => ({
        coldChannel: index === 0,
        directFirst,
        directMs: [Math.round(baseline.first), Math.round(baseline.end)],
        clientMs: [
          Math.round(sample.headersMs),
          Math.round(sample.first),
          Math.round(sample.end),
        ],
        firstChunkTokens: sample.firstChunkTokens,
        directFirstChunkTokens: baseline.firstChunkTokens,
        prefixTokens: sample.prefixTokens,
        buyerMs: [timing.firstTextMs, timing.totalMs],
        phases: timing.steps.map((step) => [
          step.phase,
          step.durationMs,
          step.count ?? 1,
        ]),
      })),
    }),
  );
}

const requested = process.env.GYBLOS_LAB_ROUTE_WINDOW;
if (requested !== undefined) assert.equal(requested, '2');
for (const name of engines)
  for (const mode of transports)
    for (const gateway of [false, true])
      for (const width of requested ? [undefined, 2] : [undefined])
        void test(
          'direct vs ' +
            (gateway ? 'Gateway' : 'buyer') +
            ' over ' +
            mode +
            ' with ' +
            name +
            (width ? ' (window ' + width + ')' : ''),
          { timeout: timeoutMs },
          async (t) => compare(t, name, mode, gateway, width),
        );
