import assert from 'node:assert/strict';
import { test } from 'node:test';

import { OPENAI_LIMITS } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { Engine } from '@gyblos/protocol/engine';

import {
  DONE,
  FAKE_OPENAI_MODEL,
  sse,
  startFakeOpenAi,
  type Completion,
} from './support/fake-openai';

const CONTEXT = 32_768;

const delta = (fields: Record<string, unknown>, finish: string | null = null) =>
  sse({
    object: 'chat.completion.chunk',
    model: FAKE_OPENAI_MODEL,
    choices: [{ index: 0, delta: fields, finish_reason: finish }],
  });
const thinking = (text: string) => delta({ reasoning_content: text });
const answer = (text: string) => delta({ content: text });
const ended = (reason = 'stop') => delta({}, reason);
const counted = (completion: number, details?: Record<string, number>) =>
  sse({
    object: 'chat.completion.chunk',
    model: FAKE_OPENAI_MODEL,
    choices: [],
    usage: {
      prompt_tokens: 3,
      completion_tokens: completion,
      ...(details ? { completion_tokens_details: details } : {}),
    },
  });

function streamOf(body: string): Completion {
  return (response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(body);
  };
}

function engineAt(
  base: string,
  thinkingSwitch?: 'enable_thinking' | 'chat_template',
): Engine {
  return createOpenAiEngine(
    {
      base,
      model: FAKE_OPENAI_MODEL,
      contextTokens: CONTEXT,
      recountable: false,
      ...(thinkingSwitch ? { thinking: thinkingSwitch } : {}),
    },
    fetch,
  );
}

function recorder() {
  const order: string[] = [];
  const input = {
    onReasoning: async (text: string) => {
      order.push(`reasoning:${text}`);
    },
    onText: async (text: string) => {
      order.push(`text:${text}`);
    },
  };
  return { order, input };
}

function chatRequest(seen: { url: string; body: string }[]) {
  const request = seen.find((item) => item.url.endsWith('/chat/completions'));
  assert.ok(request);
  return JSON.parse(request.body) as Record<string, unknown>;
}

void test('a Qwen-style hosted server thinks within the budget of a non-off level and the answer follows its reasoning', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      thinking('plan ') +
        thinking('steps') +
        answer('ok') +
        ended() +
        counted(9, { reasoning_tokens: 6 }) +
        DONE,
    ),
  );
  try {
    const { order, input } = recorder();
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 4096,
      reasoning: REASONING_LEVELS.HIGH,
      ...input,
    });
    assert.deepEqual(chatRequest(server.seen), {
      model: FAKE_OPENAI_MODEL,
      messages: [{ role: 'user', content: 'synthetic' }],
      max_tokens: 4096,
      stream: true,
      stream_options: { include_usage: true },
      enable_thinking: true,
      thinking_budget: 3072,
    });
    assert.equal(result.text, 'ok');
    assert.equal(result.reasoning, 'plan steps');
    assert.equal(result.usage.outputTokens, 9);
    assert.deepEqual(order, ['reasoning:plan ', 'reasoning:steps', 'text:ok']);
  } finally {
    await server.close();
  }
});

void test('a thinking budget is a share of the answer limit, so every level leaves room for the answer', async () => {
  for (const [maxTokens, level, budget] of [
    [4096, REASONING_LEVELS.LOW, 1024],
    [4096, REASONING_LEVELS.MEDIUM, 2048],
    [32768, REASONING_LEVELS.LOW, 8192],
    [32768, REASONING_LEVELS.MEDIUM, 16384],
    [32768, REASONING_LEVELS.HIGH, 24576],
    [512, REASONING_LEVELS.HIGH, 384],
    [1, REASONING_LEVELS.LOW, 1],
  ] as const) {
    const server = await startFakeOpenAi(
      streamOf(answer('ok') + ended() + counted(1) + DONE),
    );
    try {
      await engineAt(server.base, 'enable_thinking').generate({
        prompt: 'synthetic',
        maxTokens,
        reasoning: level,
        onReasoning: async () => {},
      });
      assert.equal(chatRequest(server.seen).thinking_budget, budget);
    } finally {
      await server.close();
    }
  }
});

void test('an off level keeps a Qwen-style hosted server thinking off and never delivers what it thinks anyway', async () => {
  const server = await startFakeOpenAi(
    streamOf(thinking('private') + answer('ok') + ended() + counted(4) + DONE),
  );
  try {
    const { order, input } = recorder();
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.OFF,
      ...input,
    });
    const body = chatRequest(server.seen);
    assert.equal(body.enable_thinking, false);
    assert.equal('thinking_budget' in body, false);
    assert.equal(result.text, 'ok');
    assert.equal('reasoning' in result, false);
    assert.deepEqual(order, ['text:ok']);
  } finally {
    await server.close();
  }
});

void test('a local server gets the template switch and the effort of a non-off level', async () => {
  const server = await startFakeOpenAi(
    streamOf(thinking('draft') + answer('ok') + ended() + counted(4) + DONE),
  );
  try {
    const result = await engineAt(server.base, 'chat_template').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.MEDIUM,
      onReasoning: async () => {},
    });
    const body = chatRequest(server.seen);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true });
    assert.deepEqual(body.reasoning, { effort: 'medium' });
    assert.equal('enable_thinking' in body, false);
    assert.equal(result.reasoning, 'draft');
  } finally {
    await server.close();
  }
});

void test('a reasoning-only answer is valid when its reasoning was delivered', async () => {
  const server = await startFakeOpenAi(
    streamOf(thinking('ponder') + ended() + counted(5) + DONE),
  );
  try {
    const { order, input } = recorder();
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.LOW,
      ...input,
    });
    assert.equal(result.text, '');
    assert.equal(result.reasoning, 'ponder');
    assert.equal(result.finishReason, ENGINE_DONE_REASONS.STOP);
    assert.deepEqual(order, ['reasoning:ponder']);
  } finally {
    await server.close();
  }
});

void test('reasoning cut by the length limit is a valid answer when it was delivered', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      thinking('still ') +
        thinking('thinking') +
        ended('length') +
        counted(64) +
        DONE,
    ),
  );
  try {
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.LOW,
      onReasoning: async () => {},
    });
    assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
    assert.equal(result.text, '');
    assert.equal(result.reasoning, 'still thinking');
  } finally {
    await server.close();
  }
});

void test('an answer with neither visible text nor reasoning stays an invalid response', async () => {
  const server = await startFakeOpenAi(streamOf(ended() + counted(5) + DONE));
  try {
    await assert.rejects(
      engineAt(server.base, 'enable_thinking').generate({
        prompt: 'synthetic',
        maxTokens: 64,
        reasoning: REASONING_LEVELS.LOW,
        onReasoning: async () => {},
      }),
      { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
    );
  } finally {
    await server.close();
  }
});

void test('an off answer spent entirely on reasoning stays an invalid response', async () => {
  const server = await startFakeOpenAi(
    streamOf(thinking('private') + ended() + counted(5) + DONE),
  );
  try {
    await assert.rejects(
      engineAt(server.base, 'enable_thinking').generate({
        prompt: 'synthetic',
        maxTokens: 64,
        reasoning: REASONING_LEVELS.OFF,
        onReasoning: async () => {},
      }),
      { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
    );
  } finally {
    await server.close();
  }
});

void test('each streamed reasoning fragment renews the generation deadline', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      thinking('a') +
        thinking('b') +
        thinking('c') +
        ended() +
        counted(4) +
        DONE,
    ),
  );
  try {
    let renewals = 0;
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.LOW,
      onReasoning: async () => {},
      onFragment: async () => {
        renewals++;
      },
    });
    assert.equal(result.reasoning, 'abc');
    assert.equal(renewals, 3);
  } finally {
    await server.close();
  }
});

void test('reasoning and visible text share one output bound', async () => {
  const limit = OPENAI_LIMITS.outputCharacters;
  const piece = 'x'.repeat(65_000);
  const reasoning = Array.from({ length: 4 }, () => thinking(piece)).join('');
  const overflow = answer('y'.repeat(limit - 4 * piece.length + 1));
  const server = await startFakeOpenAi(
    streamOf(reasoning + overflow + ended() + counted(4) + DONE),
  );
  try {
    await assert.rejects(
      engineAt(server.base, 'enable_thinking').generate({
        prompt: 'synthetic',
        maxTokens: 64,
        reasoning: REASONING_LEVELS.LOW,
        onReasoning: async () => {},
        onText: async () => {},
      }),
      { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
    );
  } finally {
    await server.close();
  }
});

void test('provider reasoning token details do not change the reported output count', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      thinking('t') +
        answer('ok') +
        ended() +
        counted(5, { reasoning_tokens: 3 }) +
        DONE,
    ),
  );
  try {
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.LOW,
      onReasoning: async () => {},
    });
    assert.equal(result.usage.outputTokens, 5);
  } finally {
    await server.close();
  }
});

void test('a provider reasoning token count within the completion count is reported as reasoningTokens', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      thinking('t') +
        answer('ok') +
        ended() +
        counted(5, { reasoning_tokens: 3 }) +
        DONE,
    ),
  );
  try {
    const result = await engineAt(server.base, 'enable_thinking').generate({
      prompt: 'synthetic',
      maxTokens: 64,
      reasoning: REASONING_LEVELS.LOW,
      onReasoning: async () => {},
    });
    assert.equal(result.usage.reasoningTokens, 3);
  } finally {
    await server.close();
  }
});

void test('an off request ignores malformed hidden reasoning, as it did before reasoning was delivered', async () => {
  const server = await startFakeOpenAi(
    streamOf(
      delta({ reasoning_content: 42 }) +
        answer('ok') +
        ended() +
        counted(5) +
        DONE,
    ),
  );
  try {
    const result = await engineAt(server.base).generate({
      prompt: 'synthetic',
      maxTokens: 64,
    });
    assert.equal(result.text, 'ok');
    assert.equal('reasoning' in result, false);
  } finally {
    await server.close();
  }
});
