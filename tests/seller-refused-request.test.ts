import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { statusFailure } from '@gyblos/core/engine-failures';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import {
  EngineError,
  type Engine,
  type EngineResult,
} from '@gyblos/protocol/engine';

const RESULT: EngineResult = {
  text: 'answer',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: {
    inputTokens: 1,
    outputTokens: 1,
    totalDurationNs: 0,
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  },
};
const MODEL = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
const REFUSALS = [400, 413, 422];
const DOWN = [404, 500, 503];
const LISTED_S = 30;
const DEMAND_S = 120;
const QUESTION = { prompt: 'x', maxTokens: 1 };
const INVALID = new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
const FAULTS = [
  { fault: 'refuses with 400', failure: statusFailure(400) },
  { fault: 'answers with an invalid answer', failure: INVALID },
];

const calls = (name: string, written: string) => {
  const call = { index: 0, id: 'a', function: { name, arguments: written } };
  return [
    { choices: [{ delta: { tool_calls: [call] }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 9, completion_tokens: 9 } },
  ];
};
const INVALID_CALLS = [
  { mistake: 'broken JSON', events: calls('get_time', '{"zone":') },
  { mistake: 'an unknown tool', events: calls('get_date', '{}') },
];
function writes(events: unknown[]): Promise<unknown> {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  const engine = createOpenAiEngine(
    {
      base: 'https://llm.example/v1',
      model: 'm',
      contextTokens: 8192,
      recountable: false,
    },
    async () =>
      new Response(`${body.join('')}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  return engine.generate({
    messages: [{ role: 'user', content: 'Time?' }],
    tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
    maxTokens: 64,
  });
}

async function flush() {
  for (let turn = 0; turn < 10; turn++)
    await new Promise((resolve) => setImmediate(resolve));
}

function seller(t: TestContext, places: number) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const start = Date.now();
  const state: { failure?: unknown; checks: number; checkFails: boolean } = {
    checks: 0,
    checkFails: false,
  };
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1000));
  const engine: Engine = {
    describe: async () => MODEL,
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: MODEL_IDENTITIES.DIGEST,
    }),
    generate: async () => {
      await wait();
      if (state.failure) throw state.failure;
      return RESULT;
    },
  };
  const offer = observeControlReadiness(
    engine,
    start + OFFER_LIFETIME_MS,
    Date.now,
    {
      model: MODEL,
      check: async () => {
        state.checks++;
        await wait();
        if (state.checkFails) throw state.failure;
        return { model: MODEL, offerExpiresAt: Date.now() + OFFER_LIFETIME_MS };
      },
    },
    { perOffer: places, slots: new GenerationSlots(places) },
  );
  offer.start(async () => {});
  t.after(() => offer.stop());
  const listed = () => offer.readiness().validUntil > Date.now();
  const pass = async (seconds: number) => {
    for (let step = 0; step < seconds * 4; step++) {
      t.mock.timers.tick(250);
      await flush();
    }
  };
  const ask = async () => {
    const hold = offer.reserve();
    assert.ok(hold);
    const answer = hold.engine.generate(QUESTION).then(
      () => true,
      () => false,
    );
    await pass(1);
    return answer;
  };
  return { start, state, offer, listed, pass, ask };
}

async function staysListed(t: TestContext, places: number, failure: unknown) {
  const { state, listed, pass, ask } = seller(t, places);
  state.failure = failure;
  assert.equal(await ask(), false);
  assert.equal(listed(), true);
  state.failure = undefined;
  for (let second = 0; second < 15; second++) {
    await pass(1);
    assert.equal(listed(), true);
  }
  assert.equal(state.checks, 1);
  assert.equal(await ask(), true);
}

for (const places of [1, 2]) {
  for (const status of REFUSALS)
    void test(`a question the engine refuses with ${status} keeps the offer listed and has the engine checked (${places} at once)`, (t) =>
      staysListed(t, places, statusFailure(status)));

  for (const { mistake, events } of INVALID_CALLS)
    void test(`a tool call the model writes with ${mistake} keeps the offer listed and has the engine checked (${places} at once)`, async (t) => {
      const failure = await writes(events).catch((error: unknown) => error);
      assert.ok(failure instanceof EngineError);
      assert.equal(failure.code, ENGINE_ERROR_CODES.INVALID_RESPONSE);
      await staysListed(t, places, failure);
    });

  for (const { fault, failure } of FAULTS) {
    void test(`an engine that ${fault} also in its own check leaves the list (${places} at once)`, async (t) => {
      const { state, listed, pass, ask } = seller(t, places);
      Object.assign(state, { failure, checkFails: true });
      await ask();
      await pass(15);
      assert.equal(listed(), false);
    });

    void test(`an engine that ${fault} every time leaves the list under constant demand (${places} at once)`, async (t) => {
      const { start, state, offer, listed, pass } = seller(t, places);
      Object.assign(state, { failure, checkFails: true });
      let last = 0;
      while (Date.now() - start < DEMAND_S * 1000) {
        for (let place = 0; listed() && place < places; place++)
          void offer
            .reserve()
            ?.engine.generate(QUESTION)
            .catch(() => undefined);
        await pass(0.25);
        if (listed()) last = (Date.now() - start) / 1000;
      }
      assert.ok(last <= LISTED_S, `still listed after ${last} s`);
    });
  }
}

for (const status of DOWN)
  void test(`an engine that answers ${status} is not listed until a check passes`, async (t) => {
    const { state, listed, pass, ask } = seller(t, 1);
    Object.assign(state, { failure: statusFailure(status), checkFails: true });
    await ask();
    assert.equal(listed(), false);
    await pass(15);
    assert.equal(listed(), false);
    Object.assign(state, { failure: undefined, checkFails: false });
    await pass(15);
    assert.equal(listed(), true);
  });
