import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { ROUTES } from '@gyblos/config';
import { cachedInput } from '@gyblos/core/engine-provider';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { readingSpeedEngine } from '@gyblos/node/reading-speed';
import {
  liveSellerOffer,
  prepareSellerOffers,
} from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
} from '@gyblos/protocol/constants';
import {
  inferenceWireUsage,
  type Engine,
  type EngineInput,
  type EngineUsage,
} from '@gyblos/protocol/engine';

import { block, end, start, text } from './support/fake-anthropic';
import { startFakeOllama } from './support/fake-ollama';
import { chunk, finish, sse } from './support/fake-openai';
import { BASE } from './support/node-config-fixtures';

async function generated(
  body: string,
  engineAt: (base: string) => Engine,
  meter = true,
) {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === ROUTES.ollamaTags) {
      const models = [{ name: MODEL.name, digest: MODEL.digest }];
      response.end(JSON.stringify({ models }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const cached: number[] = [];
  const final: EngineUsage[] = [];
  try {
    const result = await engineAt(`http://127.0.0.1:${port}`).generate({
      prompt: 'x',
      maxTokens: 8,
      onCachedInput: (tokens) => cached.push(tokens),
      ...(meter && {
        onFinalMetering: (_text, usage) => final.push(usage),
      }),
    });
    return { cached, final, usage: result.usage };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function checkReads(
  report: Awaited<ReturnType<typeof generated>>,
  total: number,
  expected?: number,
) {
  assert.deepEqual(report.cached, expected === undefined ? [] : [expected]);
  for (const usage of [report.usage, ...report.final]) {
    assert.equal(usage.inputTokens, total);
    assert.equal(
      Object.hasOwn(usage, 'cachedInputTokens'),
      expected !== undefined,
    );
    assert.equal(usage.cachedInputTokens, expected);
    assert.equal(
      JSON.stringify(inferenceWireUsage(usage)).includes('ached'),
      false,
    );
  }
}

const chatEngine = (base: string) =>
  createOpenAiEngine({
    base: `${base}/v1`,
    model: 'synthetic',
    contextTokens: 4096,
    recountable: false,
  });

const openAi = (usage: Record<string, unknown>) =>
  generated(
    chunk('Hello') +
      finish() +
      sse({
        choices: [],
        usage: { prompt_tokens: 100, completion_tokens: 2, ...usage },
      }),
    chatEngine,
  );

void test('engine-openai reports the cached input of vLLM, SGLang, llama.cpp and hosted APIs', async () => {
  for (const count of [0, 64, 100]) {
    const report = await openAi({
      prompt_tokens_details: { cached_tokens: count },
    });
    assert.equal(report.final.length, 1);
    checkReads(report, 100, count);
  }
  for (const usage of [
    {},
    { prompt_tokens_details: null },
    { prompt_tokens_details: { cached_tokens: null } },
  ])
    checkReads(
      await openAi({ ...usage, prompt_cache_hit_tokens: 32 }),
      100,
      32,
    );
  checkReads(
    await openAi({
      prompt_tokens_details: { cached_tokens: 32 },
      prompt_cache_hit_tokens: null,
    }),
    100,
    32,
  );
});

void test('a Mistral-compatible final choice reports reads within the total prompt, separately from writes', async () => {
  const report = await generated(
    chunk('Hello') +
      sse({
        choices: [{ index: 0, delta: {}, finish_reason: 'model_length' }],
        usage: {
          prompt_tokens: 15,
          completion_tokens: 2,
          prompt_tokens_details: { cached_tokens: 7, cache_write_tokens: 5 },
        },
      }),
    chatEngine,
  );
  assert.equal(report.final.length, 1);
  checkReads(report, 15, 7);
  for (const usage of [report.usage, ...report.final])
    assert.equal(usage.cacheWriteInputTokens, 5);
});

void test('OpenAI running cache counts cannot stand in for missing terminal evidence', async () => {
  const counts = { prompt_tokens: 100, completion_tokens: 2 };
  const running = sse({
    choices: [],
    usage: { ...counts, prompt_tokens_details: { cached_tokens: 64 } },
  });
  const body = chunk('Hello') + running + finish();
  checkReads(await generated(body, chatEngine, false), 100);
  checkReads(await generated(body + sse({ usage: counts }), chatEngine), 100);
});

void test('a missing or impossible cached count is unknown, never zero, and the answer is served', async () => {
  for (const usage of [
    {},
    { prompt_tokens_details: null },
    { prompt_tokens_details: { cached_tokens: null } },
    { prompt_tokens_details: { cached_tokens: 101 } },
    { prompt_tokens_details: { cached_tokens: -1 } },
    { prompt_tokens_details: { cached_tokens: '64' } },
    { prompt_tokens_details: { cached_tokens: 1.5 } },
    { prompt_cache_hit_tokens: 101 },
    { prompt_tokens_details: { cached_tokens: 5 }, prompt_cache_hit_tokens: 6 },
  ]) {
    const report = await openAi(usage);
    assert.equal(report.final.length, 1);
    checkReads(report, 100);
  }
  assert.equal(cachedInput(1.5, 10), undefined);
});

const anthropic = (usage: Record<string, unknown>) =>
  generated(start(3, usage) + block() + text('Hello') + end(), (base) =>
    createAnthropicEngine({
      base,
      model: 'synthetic',
      contextTokens: 4096,
      apiKey: 'synthetic',
    }),
  );

void test('engine-anthropic keeps private writes separate from reported cache reads', async () => {
  for (const [reads, writes] of [
    [7, 5],
    [0, 5],
    [undefined, 5],
    [7, 0],
    [7, undefined],
  ]) {
    const report = await anthropic({
      cache_creation_input_tokens: writes,
      cache_read_input_tokens: reads,
    });
    checkReads(report, 3 + (writes ?? 0) + (reads ?? 0), reads);
    assert.equal(report.usage.cacheWriteInputTokens, writes);
  }
  checkReads(await anthropic({}), 3);
});

void test('engine-anthropic rejects malformed cache counts and unsafe total input', async () => {
  for (const count of [-1, 1.5, '7', Number.MAX_SAFE_INTEGER]) {
    for (const field of [
      'cache_read_input_tokens',
      'cache_creation_input_tokens',
    ]) {
      await assert.rejects(anthropic({ [field]: count }), {
        code: ENGINE_ERROR_CODES.INVALID_RESPONSE,
      });
    }
  }
});

void test('engine-ollama reports its cached prompt tokens, and nothing on a release without the field', async () => {
  const ollama = (fields: Record<string, unknown>) =>
    generated(
      JSON.stringify({
        model: MODEL.name,
        response: 'Hello',
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 100,
        eval_count: 2,
        total_duration: 3,
        load_duration: 0,
        prompt_eval_duration: 1,
        eval_duration: 2,
        ...fields,
      }) + '\n',
      (base) => createOllamaEngine(`${base}/`),
    );
  for (const count of [90, 100, 0, undefined])
    checkReads(await ollama({ prompt_eval_cached_count: count }), 100, count);
  for (const count of [-1, 1.5, '7', 101, null])
    checkReads(await ollama({ prompt_eval_cached_count: count }), 100);
});

function timedEngine(answers: { cached?: number; durationNs: number }[]) {
  return {
    capabilities: () => ({}),
    describe: async () => ({ name: 'synthetic', contextTokens: 16_384 }),
    generate: async (input: EngineInput) => {
      const { cached, durationNs } = answers.shift()!;
      if (cached !== undefined) input.onCachedInput?.(cached);
      return {
        text: 'ok',
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 10_000,
          outputTokens: 1,
          totalDurationNs: durationNs,
          loadDurationNs: 0,
          inputDurationNs: durationNs,
          outputDurationNs: 0,
        },
      };
    },
  } as unknown as Engine;
}

void test('cached input does not make a seller look faster at reading', async () => {
  const answers: { inputTokens: number; cachedTokens?: number }[] = [];
  const reading = readingSpeedEngine(
    timedEngine([
      { durationNs: 100e9 },
      { cached: 9_000, durationNs: 10e9 },
      { cached: 9_900, durationNs: 1e9 },
    ]),
    (answer) => answers.push(answer),
  );
  const ask = () => reading.engine.generate({ prompt: 'x', maxTokens: 1 });
  await ask();
  assert.equal(reading.tokensPerSecond(), 100);
  await ask();
  assert.equal(reading.tokensPerSecond(), 100);
  await ask();
  assert.equal(reading.tokensPerSecond(), 100);
  assert.deepEqual(answers, [
    { inputTokens: 10_000 },
    { inputTokens: 10_000, cachedTokens: 9_000 },
    { inputTokens: 10_000, cachedTokens: 9_900 },
  ]);
});

void test('a served answer is counted under its offer, and the warmup is not', async () => {
  const ollama = await startFakeOllama();
  try {
    const parsed = parseNodeConfig(
      BASE +
        `[[offers]]\nmodel = "qwen3:0.6b"\nreasoning = ["off"]\nengine = { kind = "ollama", url = "${ollama.url}/" }\n` +
        'free = { daily_token_cap = 200000, per_buyer_cap = 5000 }\n',
    );
    assert.ok(parsed.ok);
    const counted: [string, { inputTokens: number }][] = [];
    const dependencies = {
      fetch: globalThis.fetch,
      environment: {},
      snapshot: async () => ({
        source: 'linux-memavailable' as const,
        vmAvailableBytes: 8 * 1024 ** 3,
        cgroup: null,
      }),
      record: async () => undefined,
      cachedInput: {
        record: (modelId: string, answer: { inputTokens: number }) => {
          counted.push([modelId, answer]);
        },
      },
    };
    const { ready } = await prepareSellerOffers(
      sellerSettings(parsed.config, {}),
      dependencies,
    );
    const [offer] = ready;
    assert.ok(offer);
    const metering = { mode: CONTROL_METERING_MODES.DECLARED };
    const live = await liveSellerOffer(
      { ...offer, prepared: { ...offer.prepared, metering } },
      dependencies,
    );
    assert.deepEqual(counted, []);
    const { usage } = await live.engine.generate({ prompt: 'x', maxTokens: 8 });
    assert.deepEqual(counted, [
      ['qwen3-0.6b', { inputTokens: usage.inputTokens }],
    ]);
  } finally {
    await ollama.close();
  }
});

void test('seller reading speed observation also forwards the current request cache count', async () => {
  const seen: number[] = [];
  const seller = readingSpeedEngine(
    timedEngine([{ cached: 27, durationNs: 10 }]),
  );
  await seller.engine.generate({
    prompt: 'synthetic',
    maxTokens: 5,
    onCachedInput: (count) => seen.push(count),
  });
  assert.deepEqual(seen, [27]);
});
