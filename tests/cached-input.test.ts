import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROUTES } from '@gyblos/config';
import { cachedInput } from '@gyblos/core/engine-provider';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  openCachedInput,
  parseCachedInput,
  recentCachedInput,
} from '@gyblos/node/cached-input';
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
} from '@gyblos/protocol/constants';
import type { Engine, EngineInput } from '@gyblos/protocol/engine';

import { startFakeOllama } from './support/fake-ollama';
import { BASE } from './support/node-config-fixtures';

const DAY = 86_400_000;
const NOW = 20_000 * DAY + 5;
const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

async function generated(body: string, engineAt: (base: string) => Engine) {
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
  try {
    const result = await engineAt(`http://127.0.0.1:${port}`).generate({
      prompt: 'x',
      maxTokens: 8,
      onCachedInput: (tokens) => cached.push(tokens),
    });
    return { cached, usage: result.usage };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const openAi = (usage: Record<string, unknown>) =>
  generated(
    sse({ choices: [{ index: 0, delta: { content: 'Hello' } }] }) +
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
      sse({
        choices: [],
        usage: { prompt_tokens: 100, completion_tokens: 2, ...usage },
      }),
    (base) =>
      createOpenAiEngine({
        base: `${base}/v1`,
        model: 'synthetic',
        contextTokens: 4096,
        recountable: false,
      }),
  );

void test('engine-openai reports the cached input of vLLM, SGLang, llama.cpp and hosted APIs', async () => {
  const report = await openAi({ prompt_tokens_details: { cached_tokens: 64 } });
  assert.deepEqual(report.cached, [64]);
  assert.equal(report.usage.inputTokens, 100);
  assert.equal(JSON.stringify(report.usage).includes('ached'), false);
  assert.deepEqual(
    (await openAi({ prompt_cache_hit_tokens: 32 })).cached,
    [32],
  );
  assert.deepEqual(
    (await openAi({ prompt_tokens_details: { cached_tokens: 0 } })).cached,
    [0],
  );
});

void test('a missing or impossible cached count is unknown, never zero, and the answer is served', async () => {
  for (const usage of [
    {},
    { prompt_tokens_details: null },
    { prompt_tokens_details: { cached_tokens: null } },
    { prompt_tokens_details: { cached_tokens: 101 } },
    { prompt_tokens_details: { cached_tokens: -1 } },
    { prompt_tokens_details: { cached_tokens: '64' } },
  ]) {
    const report = await openAi(usage);
    assert.deepEqual(report.cached, [], JSON.stringify(usage));
    assert.equal(report.usage.inputTokens, 100);
  }
  assert.equal(cachedInput(1.5, 10), undefined);
});

void test('engine-anthropic reports cache reads, not cache writes', async () => {
  const anthropic = (usage: Record<string, unknown>) =>
    generated(
      sse({
        type: 'message_start',
        message: { usage: { input_tokens: 3, ...usage } },
      }) +
        sse({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }) +
        sse({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hello' },
        }) +
        sse({
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 4 },
        }),
      (base) =>
        createAnthropicEngine({
          base,
          model: 'synthetic',
          contextTokens: 4096,
          apiKey: 'synthetic',
        }),
    );
  const report = await anthropic({
    cache_creation_input_tokens: 5,
    cache_read_input_tokens: 7,
  });
  assert.deepEqual(report.cached, [7]);
  assert.equal(report.usage.inputTokens, 15);
  assert.deepEqual((await anthropic({})).cached, []);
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
  const report = await ollama({ prompt_eval_cached_count: 90 });
  assert.deepEqual(report.cached, [90]);
  assert.equal(report.usage.inputTokens, 100);
  assert.deepEqual((await ollama({})).cached, []);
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

async function withFile(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cache-'));
  try {
    await run(join(root, 'cached-input.json'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const stored = async (path: string) =>
  recentCachedInput(parseCachedInput(await readFile(path, 'utf8'))!, NOW);

void test('cached input adds up by model over seven days, across restarts, and older days go', () =>
  withFile(async (path) => {
    let now = NOW - 7 * DAY;
    const open = () => openCachedInput({ path, now: () => now });
    const first = await open();
    first.record('model-a', { inputTokens: 777_777, cachedTokens: 777_777 });
    await first.close();
    now = NOW - 6 * DAY;
    const second = await open();
    second.record('model-a', { inputTokens: 100, cachedTokens: 40 });
    second.record('model-b', { inputTokens: 50 });
    await second.close();
    now = NOW;
    const third = await open();
    third.record('model-a', { inputTokens: 100, cachedTokens: 0 });
    third.record('model-a', { inputTokens: 70 });
    third.record('model-a', { inputTokens: 0, cachedTokens: 0 });
    await third.close();
    assert.deepEqual(await stored(path), [
      {
        modelId: 'model-a',
        answers: 3,
        reported: 2,
        inputTokens: 200,
        cachedTokens: 40,
      },
      {
        modelId: 'model-b',
        answers: 1,
        reported: 0,
        inputTokens: 0,
        cachedTokens: 0,
      },
    ]);
    assert.equal((await readFile(path, 'utf8')).includes('777777'), false);
  }));

void test('a damaged file starts again and a failed write reports once without touching the answer', () =>
  withFile(async (path) => {
    await writeFile(path, '{"version":1,"days":[{"day":-1}]}');
    const usage = await openCachedInput({ path, now: () => NOW });
    usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
    await usage.close();
    assert.equal((await stored(path))[0]!.cachedTokens, 5);
    const records: Record<string, unknown>[] = [];
    const broken = await openCachedInput({
      path: join(path, 'not-a-directory'),
      now: () => NOW,
      diagnostics: (record) => {
        records.push({ ...record });
      },
    });
    broken.record('private-canary', { inputTokens: 10, cachedTokens: 5 });
    await broken.settled();
    broken.record('private-canary', { inputTokens: 10, cachedTokens: 5 });
    await broken.close();
    assert.equal(records.length, 1);
    assert.equal(records[0]!.code, 'SELLER_CACHED_INPUT_WRITE_FAILED');
    assert.doesNotMatch(JSON.stringify(records), /private-canary|not-a-dir/);
  }));

void test('only a well-formed cached input file is read', () => {
  const row = {
    day: 20_000,
    modelId: 'model-a',
    answers: 2,
    reported: 1,
    inputTokens: 10,
    cachedTokens: 5,
  };
  const text = (value: unknown) => JSON.stringify({ version: 1, days: value });
  assert.deepEqual(parseCachedInput(text([row])), [row]);
  for (const bad of [
    '{',
    'null',
    JSON.stringify({ version: 2, days: [row] }),
    text({}),
    text([{ ...row, cachedTokens: 11 }]),
    text([{ ...row, reported: 3 }]),
    text([{ ...row, answers: 1.5 }]),
    text([{ ...row, modelId: 'x\u001b[31m' }]),
  ])
    assert.equal(parseCachedInput(bad), undefined, bad);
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
