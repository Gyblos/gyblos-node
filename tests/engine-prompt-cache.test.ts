import assert from 'node:assert/strict';
import test from 'node:test';

import { createSellerEngine } from '@gyblos/node/engine-registry';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  ENGINE_ERROR_CODES,
  ENGINE_KINDS,
  type EngineKind,
} from '@gyblos/protocol/constants';

import { block, end, start, text } from './support/fake-anthropic';
import { chunk, finish, sse } from './support/fake-openai';
import { BASE, FAKE_SECRET, offer } from './support/node-config-fixtures';

function configured(kind: EngineKind, cache?: string) {
  const field = cache === undefined ? '' : ', prompt_cache = ' + cache;
  const url =
    kind === ENGINE_KINDS.OPENAI
      ? 'https://engine.example.org/v1'
      : 'https://engine.example.org';
  return parseNodeConfig(
    BASE +
      offer({
        model: 'hosted-model',
        engine: `{ kind = "${kind}", url = "${url}", context_tokens = 8192, api_key_env = "HOSTED_KEY"${field} }`,
        extra: 'custom = true\nreasoning = ["off"]',
      }),
  );
}

void test('seller prompt caching is an explicit per-engine boolean for compatible API adapters', () => {
  for (const kind of [ENGINE_KINDS.OPENAI, ENGINE_KINDS.ANTHROPIC]) {
    for (const enabled of [true, false, undefined]) {
      const parsed = configured(kind, enabled?.toString());
      assert.ok(parsed.ok);
      assert.equal(parsed.config.offers[0]?.engine.promptCache, enabled);
    }
    assert.equal(configured(kind, '"true"').ok, false);
  }
  assert.equal(configured(ENGINE_KINDS.OLLAMA, 'true').ok, false);
  assert.equal(configured(ENGINE_KINDS.OLLAMA, 'false').ok, false);
});

const opaque = 'af'.repeat(32);
async function run(
  kind: EngineKind,
  flag: string | undefined,
  stream: string,
  key?: string,
) {
  const parsed = configured(kind, flag);
  assert.ok(parsed.ok);
  const environment = { HOSTED_KEY: FAKE_SECRET };
  const [settings] = sellerSettings(parsed.config, environment, {
    paidSelling: true,
  }).offers;
  assert.ok(settings);
  let body: unknown;
  const { engine } = createSellerEngine(settings.engine, {
    environment,
    fetch: async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const reads: number[] = [];
  const { usage } = await engine.generate({
    prompt: 'private content',
    maxTokens: 12,
    ...(key !== undefined && { promptCacheKey: key }),
    onCachedInput: (count) => reads.push(count),
  });
  assert.ok(typeof body === 'object' && body !== null);
  return { body, reads, usage };
}

function completion(written?: unknown) {
  return (
    chunk('hello') +
    finish() +
    sse({
      choices: [],
      usage: {
        prompt_tokens: 15,
        completion_tokens: 2,
        prompt_tokens_details: {
          cached_tokens: 7,
          cache_write_tokens: written,
        },
      },
    })
  );
}

function messages(written?: unknown) {
  return (
    start(3, {
      cache_creation_input_tokens: written,
      cache_read_input_tokens: 7,
    }) +
    block() +
    text('hello') +
    end()
  );
}

void test('a Mistral-compatible seller forwards only its enabled opaque prompt key', async () => {
  for (const flag of [undefined, 'false', 'true']) {
    const { body } = await run(ENGINE_KINDS.OPENAI, flag, completion(), opaque);
    assert.equal('cache_control' in body, false);
    if (flag === 'true') {
      assert.ok('prompt_cache_key' in body);
      assert.equal(body.prompt_cache_key, opaque);
    } else assert.equal('prompt_cache_key' in body, false);
  }
  for (const key of [
    undefined,
    '',
    'private content',
    opaque.toUpperCase(),
    opaque + '0',
    opaque.slice(1),
  ]) {
    const { body } = await run(ENGINE_KINDS.OPENAI, 'true', completion(), key);
    assert.equal('prompt_cache_key' in body, false);
  }
});

void test('Anthropic opts in to top-level ephemeral caching only and never gets the opaque key', async () => {
  for (const flag of [undefined, 'false', 'true']) {
    const { body } = await run(
      ENGINE_KINDS.ANTHROPIC,
      flag,
      messages(),
      opaque,
    );
    assert.equal('prompt_cache_key' in body, false);
    if (flag === 'true') {
      assert.ok('cache_control' in body);
      assert.deepEqual(body.cache_control, { type: 'ephemeral' });
    } else assert.equal('cache_control' in body, false);
  }
});

void test('Anthropic counts writes in total input exactly once, apart from reads', async () => {
  for (const written of [5, 0, undefined]) {
    const { reads, usage } = await run(
      ENGINE_KINDS.ANTHROPIC,
      undefined,
      messages(written),
    );
    assert.equal(usage.inputTokens, 10 + (written ?? 0));
    assert.deepEqual(reads, [7]);
    assert.equal(usage.cacheWriteInputTokens, written);
  }
});

void test('OpenAI-compatible cache writes must fit alongside reads in total input', async () => {
  for (const written of [8, 0, undefined, 9, -1, '5', 0.5]) {
    const { reads, usage } = await run(
      ENGINE_KINDS.OPENAI,
      undefined,
      completion(written),
    );
    assert.equal(usage.inputTokens, 15);
    assert.deepEqual(reads, [7]);
    assert.equal(
      usage.cacheWriteInputTokens,
      written === 8 || written === 0 ? written : undefined,
    );
  }
});

void test('separately counted upstream reasoning is kept apart from buyer completion tokens', async () => {
  for (const [reasoning, total, extra, included] of [
    [1, 18, 1, undefined],
    [6, 23, 6, undefined],
    [1, 17, undefined, 1],
    [0, 17, undefined, 0],
    [6, 17, undefined, undefined],
    [1.5, 18.5, undefined, undefined],
    [-1, 16, undefined, undefined],
  ] as const) {
    const stream =
      chunk('hello') +
      finish() +
      sse({
        choices: [],
        usage: {
          prompt_tokens: 15,
          completion_tokens: 2,
          total_tokens: total,
          completion_tokens_details: { reasoning_tokens: reasoning },
        },
      });
    const { usage } = await run(ENGINE_KINDS.OPENAI, undefined, stream);
    assert.equal(usage.outputTokens, 2);
    assert.equal(usage.additionalOutputTokens, extra);
    assert.equal(usage.reasoningTokens, included);
  }
});

void test('Anthropic rejects incompatible cache counts, including an unsafe sum of individually safe counts', async () => {
  for (const written of [Number.MAX_SAFE_INTEGER, -1, 1.5, '4']) {
    await assert.rejects(
      run(ENGINE_KINDS.ANTHROPIC, undefined, messages(written)),
      { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
    );
  }
});

void test('a strict Chat Completions API can stream usage with the cache key and no stream_options extension', async () => {
  const stream =
    chunk('hello') +
    sse({
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 15,
        completion_tokens: 2,
        prompt_tokens_details: { cached_tokens: 7 },
      },
    });
  const { body, reads } = await run(
    ENGINE_KINDS.OPENAI,
    'true, stream_options = false',
    stream,
    opaque,
  );
  assert.equal(Object.hasOwn(body, 'stream_options'), false);
  assert.ok('prompt_cache_key' in body);
  assert.equal(body.prompt_cache_key, opaque);
  assert.deepEqual(reads, [7]);
  const defaults = await run(ENGINE_KINDS.OPENAI, 'true', stream, opaque);
  assert.ok('stream_options' in defaults.body);
  assert.deepEqual(defaults.body.stream_options, { include_usage: true });
  for (const kind of [ENGINE_KINDS.ANTHROPIC, ENGINE_KINDS.OLLAMA]) {
    assert.equal(configured(kind, 'true, stream_options = false').ok, false);
  }
  assert.equal(
    configured(ENGINE_KINDS.OPENAI, 'true, stream_options = "false"').ok,
    false,
  );
});

void test('strict usage rejects a running count when the stop event omits final counts', async () => {
  const early = sse({
    choices: [],
    usage: {
      prompt_tokens: 5,
      completion_tokens: 1,
      total_tokens: 7,
      prompt_tokens_details: { cache_write_tokens: 1 },
      completion_tokens_details: { reasoning_tokens: 1 },
    },
  });
  const strict = 'true, stream_options = false';
  await assert.rejects(
    run(
      ENGINE_KINDS.OPENAI,
      strict,
      chunk('a') + early + chunk('b') + finish(),
      opaque,
    ),
    { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
  );
  const { usage, reads } = await run(
    ENGINE_KINDS.OPENAI,
    strict,
    chunk('a') + early + completion(),
    opaque,
  );
  assert.equal(usage.inputTokens, 15);
  assert.equal(usage.outputTokens, 2);
  assert.equal(usage.cacheWriteInputTokens, undefined);
  assert.equal(usage.additionalOutputTokens, undefined);
  assert.deepEqual(reads, [7]);
});
