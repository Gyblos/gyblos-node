// Runs the shared Engine contract against engine-openai with a synthetic loopback OpenAI-compatible
// server, then the adapter's own rules: request shape, the API key's reach, quota and missing usage,
// hidden reasoning, redirects and the model listing. No real provider, key or network beyond 127.0.0.1.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

import type { OpenAiThinkingSwitch } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
} from '@gyblos/protocol/constants';
import { EngineError, type Engine } from '@gyblos/protocol/engine';

import {
  assertPrivate,
  CONTRACT_TEXT,
  engineContract,
} from './support/engine-contract';
import {
  chunk,
  COMPLETE,
  contractCompletion,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  HEADERS,
  listing,
  sse,
  startFakeOpenAi,
  usage,
  type Completion,
} from './support/fake-openai';
import { FAKE_SECRET } from './support/node-config-fixtures';

const CONTEXT = 32_768;

function engineAt(
  base: string,
  options: {
    apiKey?: string;
    generationTimeoutMs?: number;
    thinking?: OpenAiThinkingSwitch;
  } = {},
): Engine {
  return createOpenAiEngine(
    {
      base,
      model: FAKE_OPENAI_MODEL,
      contextTokens: CONTEXT,
      recountable: false,
      ...(options.thinking ? { thinking: options.thinking } : {}),
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    },
    fetch,
    options.generationTimeoutMs
      ? { generationTimeoutMs: options.generationTimeoutMs }
      : {},
  );
}

engineContract('engine-openai', {
  async start(behavior, options) {
    const server = await startFakeOpenAi(contractCompletion(behavior));
    if (behavior === 'refused') await server.close();
    return {
      engine: engineAt(server.base, options),
      close: behavior === 'refused' ? async () => {} : server.close,
    };
  },
});

async function withServer(
  completion: Completion,
  use: (server: Awaited<ReturnType<typeof startFakeOpenAi>>) => Promise<void>,
  models?: Parameters<typeof startFakeOpenAi>[1],
) {
  const server = await startFakeOpenAi(completion, models);
  try {
    await use(server);
  } finally {
    await server.close();
  }
}
const stream =
  (body: string): Completion =>
  (response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(body);
  };
async function failure(engine: Engine) {
  return engine.generate({ prompt: 'synthetic', maxTokens: 8 }).then(
    () => assert.fail('generation should fail'),
    (error: unknown) => error,
  );
}

void test('engine-openai streams one user message with the upstream model, max_tokens and usage', () =>
  withServer(stream(COMPLETE), async (server) => {
    const result = await engineAt(server.base, {
      apiKey: FAKE_SECRET,
    }).generate({ prompt: 'synthetic', maxTokens: 8 });
    assert.equal(result.text, CONTRACT_TEXT.join(''));
    assert.equal(result.finishReason, ENGINE_DONE_REASONS.STOP);
    assert.equal(result.usage.inputTokens, 3);
    assert.equal(result.usage.outputTokens, 2);
    const request = server.seen.find((seen) =>
      seen.url.endsWith('/chat/completions'),
    )!;
    assert.equal(request.method, 'POST');
    assert.equal(request.authorization, `Bearer ${FAKE_SECRET}`);
    assert.deepEqual(JSON.parse(request.body), {
      model: FAKE_OPENAI_MODEL,
      messages: [{ role: 'user', content: 'synthetic' }],
      max_tokens: 8,
      stream: true,
      stream_options: { include_usage: true },
    });
  }));

void test('engine-openai asks a local Qwen3 server to keep thinking off, as the recount renders it', () =>
  withServer(stream(COMPLETE), async (server) => {
    await engineAt(server.base, { thinking: 'chat_template' }).generate({
      prompt: 'synthetic',
      maxTokens: 8,
    });
    const request = server.seen.find((seen) =>
      seen.url.endsWith('/chat/completions'),
    )!;
    const body = JSON.parse(request.body);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    // Ollama's /v1 (0.40.0, compose.yaml) ignores the template switch and maps this to think=false; vLLM,
    // SGLang and llama.cpp ignore the unknown field.
    assert.deepEqual(body.reasoning, { effort: 'none' });
  }));

void test('engine-openai leaves reasoning untouched when thinking is not disabled', () =>
  withServer(stream(COMPLETE), async (server) => {
    await engineAt(server.base).generate({ prompt: 'synthetic', maxTokens: 8 });
    const request = server.seen.find((seen) =>
      seen.url.endsWith('/chat/completions'),
    )!;
    const body = JSON.parse(request.body);
    assert.equal('reasoning' in body, false);
    assert.equal('chat_template_kwargs' in body, false);
  }));

void test('engine-openai sends the top-level enable_thinking switch only when the offer opts in', () =>
  withServer(stream(COMPLETE), async (server) => {
    await engineAt(server.base, { thinking: 'enable_thinking' }).generate({
      prompt: 'synthetic',
      maxTokens: 8,
    });
    await engineAt(server.base).generate({ prompt: 'synthetic', maxTokens: 8 });
    const [optedIn, plain] = server.seen
      .filter((seen) => seen.url.endsWith('/chat/completions'))
      .map((seen) => JSON.parse(seen.body));
    assert.equal(optedIn.enable_thinking, false);
    assert.equal('chat_template_kwargs' in optedIn, false);
    assert.equal('reasoning' in optedIn, false);
    assert.equal('enable_thinking' in plain, false);
  }));

void test('engine-openai sends no authorization without a key', () =>
  withServer(stream(COMPLETE), async (server) => {
    await engineAt(server.base).generate({ prompt: 'x', maxTokens: 8 });
    assert.ok(server.seen.every((seen) => seen.authorization === undefined));
  }));

void test('engine-openai reports a length stop', () =>
  withServer(
    stream(chunk('Hello') + finish('length') + usage(3, 8) + DONE),
    async (server) => {
      const result = await engineAt(server.base).generate({
        prompt: 'x',
        maxTokens: 8,
      });
      assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
    },
  ));

void test('engine-openai never delivers hidden reasoning text', () =>
  withServer(
    stream(
      chunk('', { reasoning_content: 'private thoughts' }) +
        COMPLETE.replace(DONE, '') +
        DONE,
    ),
    async (server) => {
      const fragments: string[] = [];
      const result = await engineAt(server.base).generate({
        prompt: 'x',
        maxTokens: 8,
        onText: async (text) => {
          fragments.push(text);
        },
      });
      assert.equal(result.text, CONTRACT_TEXT.join(''));
      assert.equal(fragments.join(''), CONTRACT_TEXT.join(''));
    },
  ));

void test('engine-openai: a completion without usage is an invalid response, even after text', () =>
  withServer(
    stream(CONTRACT_TEXT.map((text) => chunk(text)).join('') + finish() + DONE),
    async (server) => {
      const error = await failure(engineAt(server.base));
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.INVALID_RESPONSE);
    },
  ));

void test('engine-openai: a 429 for insufficient quota is quota exhaustion, never echoing the body', () =>
  withServer(
    (response) => {
      response.writeHead(429, HEADERS).end(
        JSON.stringify({
          error: {
            message: 'UPSTREAM-SECRET-MARKER',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
          },
        }),
      );
    },
    async (server) => {
      const error = await failure(
        engineAt(server.base, { apiKey: FAKE_SECRET }),
      );
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.QUOTA_EXHAUSTED);
      assertPrivate(error);
      assert.ok(!String(error.stack).includes(FAKE_SECRET));
    },
  ));

void test('engine-openai: a request the provider refuses to run is a rejection, not an unavailable engine', async () => {
  for (const [status, code] of [
    [400, ENGINE_ERROR_CODES.REJECTED],
    [422, ENGINE_ERROR_CODES.REJECTED],
    [404, ENGINE_ERROR_CODES.UNAVAILABLE],
    [503, ENGINE_ERROR_CODES.UNAVAILABLE],
  ] as const)
    await withServer(
      (response) => {
        response
          .writeHead(status, HEADERS)
          .end('{"error":{"message":"UPSTREAM-SECRET-MARKER"}}');
      },
      async (server) => {
        const error = await failure(engineAt(server.base));
        assert.ok(error instanceof EngineError);
        assert.equal(error.code, code, String(status));
        assertPrivate(error);
      },
    );
});

void test('engine-openai follows no redirect, so the key never reaches another location', () =>
  withServer(
    (response) => {
      response.writeHead(307, { location: '/elsewhere' }).end();
    },
    async (server) => {
      const error = await failure(
        engineAt(server.base, { apiKey: FAKE_SECRET }),
      );
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.UNAVAILABLE);
      assert.ok(server.seen.every((seen) => !seen.url.includes('elsewhere')));
    },
  ));

void test('engine-openai describes the listed upstream model with the configured context', () =>
  withServer(stream(COMPLETE), async (server) => {
    const engine = engineAt(server.base, { apiKey: FAKE_SECRET });
    assert.deepEqual(await engine.describe(), {
      name: FAKE_OPENAI_MODEL,
      contextTokens: CONTEXT,
    });
    const request = server.seen.at(-1)!;
    assert.equal(request.method, 'GET');
    assert.equal(request.url, '/v1/models');
    assert.equal(request.authorization, `Bearer ${FAKE_SECRET}`);
    assert.deepEqual(engine.capabilities(), {
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: false,
      modelIdentity: 'name-only',
    });
  }));

void test('engine-openai: an unlisted model is unavailable and a refused key is an auth failure', async () => {
  await withServer(
    stream(COMPLETE),
    async (server) => {
      await assert.rejects(engineAt(server.base).describe(), {
        code: ENGINE_ERROR_CODES.UNAVAILABLE,
      });
    },
    listing(['another/model']),
  );
  await withServer(
    stream(COMPLETE),
    async (server) => {
      await assert.rejects(engineAt(server.base).describe(), {
        code: ENGINE_ERROR_CODES.AUTH,
      });
    },
    (response) => {
      response.writeHead(401, HEADERS).end(sse('UPSTREAM-SECRET-MARKER'));
    },
  );
});

void test('engine-openai refuses output limits outside the request bounds before any call', () =>
  withServer(stream(COMPLETE), async (server) => {
    const engine = engineAt(server.base);
    for (const maxTokens of [0, 1.5, 1_000_000])
      await assert.rejects(engine.generate({ prompt: 'x', maxTokens }));
    assert.equal(server.seen.length, 0);
  }));

void test('engine-openai accepts the stop and length names compatible servers use', async () => {
  for (const [name, reason] of [
    ['eos', ENGINE_DONE_REASONS.STOP],
    ['eos_token', ENGINE_DONE_REASONS.STOP],
    ['model_length', ENGINE_DONE_REASONS.LENGTH],
  ] as const)
    await withServer(
      stream(chunk('Hello') + finish(name) + usage() + DONE),
      async (server) => {
        const result = await engineAt(server.base).generate({
          prompt: 'x',
          maxTokens: 8,
        });
        assert.equal(result.finishReason, reason, name);
      },
    );
  await withServer(
    stream(chunk('Hello') + finish('content_filter') + usage() + DONE),
    async (server) => {
      const error = await failure(engineAt(server.base));
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.INVALID_RESPONSE);
    },
  );
});

for (const [name, ending, code] of [
  [
    'an ending that does not match its calls',
    finish('tool_calls') + usage() + DONE,
    ENGINE_ERROR_CODES.INVALID_RESPONSE,
  ],
  ['no ending', DONE, ENGINE_ERROR_CODES.INTERRUPTED],
  ['a broken frame', 'data: {"choices":[\n\n', ENGINE_ERROR_CODES.INTERRUPTED],
] as const)
  void test(`engine-openai: ${name} after text is ${code}`, () =>
    withServer(stream(chunk('Hello') + ending), async (server) => {
      const error = await failure(engineAt(server.base));
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, code);
    }));

void test('engine-openai accepts usage sent alone, without choices', () =>
  withServer(
    stream(
      chunk('Hello') +
        finish() +
        sse({ usage: { prompt_tokens: 3, completion_tokens: 1 } }) +
        DONE,
    ),
    async (server) => {
      const result = await engineAt(server.base).generate({
        prompt: 'x',
        maxTokens: 8,
      });
      assert.equal(result.usage.outputTokens, 1);
    },
  ));

void test('engine-openai returns once finished and counted, even if the stream stays open', () =>
  withServer(
    (response) => {
      response
        .writeHead(200, { 'content-type': 'text/event-stream' })
        .write(chunk('Hello') + finish() + usage());
    },
    async (server) => {
      const result = await engineAt(server.base, {
        generationTimeoutMs: 5_000,
      }).generate({ prompt: 'x', maxTokens: 8 });
      assert.equal(result.text, 'Hello');
    },
  ));

void test('engine-openai: an answer spent entirely on hidden reasoning is an invalid response', () =>
  withServer(
    stream(
      chunk('', { reasoning_content: 'private thoughts' }) +
        finish('length') +
        usage(3, 8) +
        DONE,
    ),
    async (server) => {
      const error = await failure(engineAt(server.base));
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.INVALID_RESPONSE);
    },
  ));

void test('engine-openai bounds the whole stream, comments included', () =>
  withServer(
    stream(`: ${'x'.repeat(60_000)}\n`.repeat(40) + COMPLETE),
    async (server) => {
      const error = await failure(engineAt(server.base));
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, ENGINE_ERROR_CODES.INVALID_RESPONSE);
    },
  ));

void test('engine-openai asks OpenAI itself for max_completion_tokens', async () => {
  const bodies: unknown[] = [];
  const engine = createOpenAiEngine(
    {
      base: 'https://api.openai.com/v1',
      model: 'gpt-x',
      contextTokens: CONTEXT,
      recountable: false,
    },
    async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(COMPLETE, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  );
  await engine.generate({ prompt: 'x', maxTokens: 8 });
  assert.equal(Reflect.get(Object(bodies[0]), 'max_completion_tokens'), 8);
  assert.equal(Reflect.get(Object(bodies[0]), 'max_tokens'), undefined);
});

void test('engine-openai keeps the final usage, not an earlier running count', () =>
  withServer(
    stream(chunk('Hello') + usage(3, 1) + finish() + usage(3, 7) + DONE),
    async (server) => {
      const result = await engineAt(server.base).generate({
        prompt: 'x',
        maxTokens: 8,
      });
      assert.equal(result.usage.outputTokens, 7);
    },
  ));

void test('engine-openai treats OpenAI regional hosts as OpenAI itself', async () => {
  for (const base of [
    'https://eu.api.openai.com/v1',
    'https://api.openai.com./v1',
    'https://api.example.com/v1',
  ]) {
    let body: unknown;
    await createOpenAiEngine(
      { base, model: 'gpt-x', contextTokens: CONTEXT, recountable: false },
      async (_input, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(COMPLETE);
      },
    ).generate({ prompt: 'x', maxTokens: 8 });
    assert.equal(
      Reflect.has(Object(body), 'max_completion_tokens'),
      !base.includes('example'),
      base,
    );
  }
});

void test('an active hosted stream survives its initial generation deadline', async () =>
  withServer(
    async (response) => {
      response.writeHead(200, HEADERS);
      for (const part of ['a', 'b', 'c', 'd']) {
        response.write(chunk(part));
        await setTimeout(120);
      }
      response.end(finish() + usage() + DONE);
    },
    async (server) => {
      const result = await engineAt(server.base, {
        generationTimeoutMs: 350,
      }).generate({ prompt: 'synthetic', maxTokens: 8 });
      assert.equal(result.text, 'abcd');
    },
  ));
