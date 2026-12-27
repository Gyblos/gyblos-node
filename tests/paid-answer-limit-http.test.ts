import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { fittedAnswer } from '@gyblos/buyer/input-size';
import {
  routedRequest,
  type ModelRoute,
  type RoutedModel,
} from '@gyblos/buyer/model-routes';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const STANDARD = BATCH_CHANNEL.standardOutputTokens;
const LONGEST = BATCH_CHANNEL.maxOutputTokens;
const selection = (modelId: string) => ({
  modelId,
  variant: null,
  quantization: null,
});
const route = (id: string, extra: Partial<ModelRoute> = {}): ModelRoute => ({
  id,
  aliases: [],
  selection: selection(id),
  maxTokens: STANDARD,
  ...extra,
});
const ROUTES = [
  route('paid', { offers: { free: false, paid: true } }),
  route('chosen', { maxTokens: 2000 }),
  route('free', { offers: { free: true, paid: false } }),
  route('free-key', { freeOnly: true }),
];

async function endpoint(
  paidAnswers: boolean,
  models: ModelRoute[] | undefined,
  contexts: Record<string, { contextTokens: number; paidOnly: boolean }> = {},
) {
  const asked: { maxTokens: number; model?: RoutedModel }[] = [];
  const http = await startFreeBuyerHttp(
    async ({ maxTokens }, _signal, _onDelta, model) => {
      asked.push({ maxTokens, model });
      return {
        text: 'ok',
        usage: { inputTokens: 3, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: selection('paid'),
      maxTokens: STANDARD,
      paidAnswers,
      ...(models && { models }),
      contextTokens: async ({ id }) => contexts[id],
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  const ask = async (model: string, max?: number) => {
    const response = await operatorFetch(http.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'hi' }],
        ...(max && { max_tokens: max }),
      }),
    });
    await response.arrayBuffer();
    return response.status === 200
      ? asked.at(-1)?.maxTokens
      : `status ${response.status}`;
  };
  return { http, ask, asked };
}

void test('a paid endpoint takes up to 32,768 answer tokens where the limit was the default', async () => {
  const { http, ask, asked } = await endpoint(true, ROUTES);
  try {
    assert.equal(await ask('paid', 6000), 6000);
    assert.equal(await ask('paid', LONGEST), LONGEST);
    assert.equal(await ask('paid'), LONGEST);
    assert.equal(
      routedRequest(
        { maxTokens: 10 } as unknown as Parameters<typeof routedRequest>[0],
        asked.at(-1)?.model,
      ).maxTokens,
      STANDARD,
    );
    assert.equal(await ask('chosen'), 2000);
    assert.equal(await ask('free'), STANDARD);
    assert.equal(await ask('free-key'), STANDARD);
  } finally {
    await http.close();
  }
});

void test('an endpoint of one paid model takes the same longer answers', async () => {
  const { http, ask } = await endpoint(true, undefined);
  try {
    assert.equal(await ask('paid', 6000), 6000);
  } finally {
    await http.close();
  }
});

void test('an endpoint that never pays keeps its answer limit', async () => {
  const { http, ask } = await endpoint(false, ROUTES);
  try {
    assert.equal(await ask('paid'), STANDARD);
  } finally {
    await http.close();
  }
});

void test('the model list announces a context a request can carry, and a quarter of it, up to 32,768, on paid-only routes', async () => {
  const { http } = await endpoint(
    true,
    [route('wide'), route('narrow'), route('tiny'), route('mixed')],
    {
      wide: { contextTokens: 262_144, paidOnly: true },
      narrow: { contextTokens: 65_536, paidOnly: true },
      tiny: { contextTokens: 8192, paidOnly: true },
      mixed: { contextTokens: 262_144, paidOnly: false },
    },
  );
  try {
    const list = await operatorFetch(
      http.url.replace(/chat\/completions$/, 'models'),
    );
    const { data } = (await list.json()) as {
      data: { id: string; max_output_tokens: number; context_length: number }[];
    };
    assert.deepEqual(
      data.map((entry) => [entry.id, entry.context_length]),
      [
        ['wide', 209_715],
        ['narrow', 65_536],
        ['tiny', 8192],
        ['mixed', 52_428],
      ],
    );
    assert.deepEqual(
      data.map((entry) => [entry.id, entry.max_output_tokens]),
      [
        ['wide', LONGEST],
        ['narrow', 16_384],
        ['tiny', STANDARD],
        ['mixed', STANDARD],
      ],
    );
  } finally {
    await http.close();
  }
});

void test('a seller is never asked for more answer than its own offer allows', () => {
  assert.equal(
    fittedAnswer(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: LONGEST },
      {
        maxTokens: STANDARD,
        meteringMode: CONTROL_METERING_MODES.DECLARED,
        model: { contextTokens: 262_144 },
      } as Parameters<typeof fittedAnswer>[1],
    ),
    STANDARD,
  );
});
