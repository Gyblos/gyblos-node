import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { createInteractions } from '@gyblos/gateway/interactions';
import { OutputClock, StreamMeter } from '@gyblos/gateway/usage';
import { observedChat } from '@gyblos/gateway/view';
import { EVENT, parseBatch } from '@gyblos/sdk-analytics/browser';
import {
  createClientMeter,
  type ClientReading,
} from '@gyblos/sdk-analytics/client';

const complete = 'data: [DONE]\n\n';
function chunk(delta: object) {
  return 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
}
function sse(input: string) {
  return new Response(input, {
    headers: { 'content-type': 'text/event-stream' },
  });
}
const metadata =
  chunk({ role: 'assistant' }) +
  chunk({ content: '' }) +
  chunk({ reasoning: 'thought-canary' }) +
  chunk({ tool_calls: [{ name: 'tool-canary' }] });
void test('Playground reports the same cached subset as Activity after repeated usage', async () => {
  const totals = { prompt_tokens: 9, completion_tokens: 3 };
  const trailer = (usage: object) =>
    'data: ' + JSON.stringify({ choices: [], usage }) + '\n\n';
  const meter = new StreamMeter();
  const stream = meter.add(
    chunk({ content: 'hello' }) +
      trailer({ ...totals, prompt_tokens_details: { cached_tokens: 4 } }) +
      trailer(totals) +
      complete,
  );
  const values = await observedChat(
    async () => sse(stream),
    () => {},
    new AbortController().signal,
  );
  assert.equal(meter.tokens?.cachedInputTokens, 4);
  assert.deepEqual(values, meter.tokens);
});
void test('Playground times only first text after the consumer accepted it and distinguishes a broken 200 response from a successful stream', async () => {
  let now = 0;
  const readings: ClientReading[] = [];
  const meter = createClientMeter({
    consent: () => true,
    now: () => now,
    record: (r) => readings.push(r),
  });
  const controller = new AbortController();
  const run = (body: string) =>
    observedChat(
      async () => {
        now += 6;
        return sse(body);
      },
      (delta) => {
        if (delta) now += 12;
      },
      controller.signal,
      meter,
    );
  await run(
    metadata +
      chunk({ content: 'answer-canary' }) +
      chunk({ content: 'more' }) +
      complete,
  );
  await assert.rejects(run(metadata + chunk({ content: 'partial' })));
  await run(metadata + complete);
  await assert.rejects(
    observedChat(
      async () => sse(chunk({ content: 'unaccepted' }) + complete),
      () => {
        throw Error('write rejected');
      },
      controller.signal,
      meter,
    ),
  );
  await observedChat(
    async () => Response.json({ choices: [{ message: { content: 'text' } }] }),
    () => {},
    controller.signal,
    meter,
  );
  await assert.rejects(
    observedChat(
      async () => {
        controller.abort();
        throw Error('cancel');
      },
      () => {},
      controller.signal,
      meter,
    ),
  );
  assert.deepEqual(readings, [
    { streamed: true, outcome: 'complete', firstTextMs: 18, durationMs: 30 },
    { streamed: true, outcome: 'interrupted', firstTextMs: 18, durationMs: 18 },
    { streamed: true, outcome: 'empty', firstTextMs: null, durationMs: 6 },
    { streamed: true, outcome: 'failed', firstTextMs: null, durationMs: 0 },
    { streamed: false, outcome: 'complete', firstTextMs: null, durationMs: 0 },
    { streamed: true, outcome: 'cancelled', firstTextMs: null, durationMs: 0 },
  ]);
});
void test('console timing only runs for an opted-in workspace, is content-free and cannot outlive withdrawal', async () => {
  const bodies: string[] = [];
  const request = async (input: Request) => {
    bodies.push(await input.text());
    return Response.json({ ok: true });
  };
  const client = createInteractions(
    'internal-id',
    request,
    'https://console.test',
  );
  const guest = createInteractions(undefined, request, 'https://console.test');
  const play = (scope: typeof client) =>
    observedChat(
      async () =>
        sse(metadata + chunk({ content: 'sensitive-canary' }) + complete),
      () => {},
      new AbortController().signal,
      scope.timing,
    );
  await play(client);
  guest.allow('anonymous');
  await play(guest);
  await guest.flush();
  await client.flush();
  assert.equal(bodies.length, 0);
  client.allow('active');
  await play(client);
  await client.flush();
  assert.equal(bodies.length, 1);
  const body = bodies[0];
  assert.ok(body);
  assert.doesNotMatch(body, /canary|internal-id|reasoning|tool_calls|prompt/);
  const item = parseBatch(body, Date.now())?.[0];
  assert.equal(item?.name, EVENT.RESPONSE);
  assert.ok(item?.name === EVENT.RESPONSE);
  assert.equal(item.properties.outcome, 'complete');
  assert.ok(typeof item.properties.firstTextMs === 'number');
  const pending = play(client);
  client.withdraw();
  client.allow('new-choice');
  await pending;
  await client.flush();
  assert.equal(bodies.length, 1);
});

void test('OpenAI-compatible content arrays time the first accepted text separately from a hidden thinking block', async () => {
  const thought = {
    type: 'thinking',
    thinking: [{ type: 'text', text: 'reasoning-canary' }],
  };
  const empty =
    chunk({ content: [] }) + chunk({ content: [{ type: 'text', text: '' }] });
  const hidden = chunk({ content: [thought] });
  const visible = chunk({
    content: [
      thought,
      { type: 'text', text: 'hello' },
      { type: 'text', text: ' world' },
    ],
  });
  let clock = 0;
  const timer = new OutputClock(() => clock);
  const stream = new StreamMeter(timer);
  stream.add(empty);
  clock = 19;
  const first = stream.add(hidden);
  clock = 62;
  const last = stream.add(visible + complete);
  assert.equal(timer.values(null).reasoning, 19);
  assert.equal(timer.values(null).text, 62);
  assert.doesNotMatch(JSON.stringify(timer), /canary|hello/);
  const readings: ClientReading[] = [];
  const meter = createClientMeter({
    consent: () => true,
    now: () => clock,
    record: (value) => readings.push(value),
  });
  const answers: string[] = [];
  await observedChat(
    async () => sse(first + last),
    (fragment) => {
      answers.push(fragment);
      clock += 10;
    },
    new AbortController().signal,
    meter,
  );
  assert.deepEqual(answers, ['hello world']);
  assert.deepEqual(readings, [
    { streamed: true, outcome: 'complete', firstTextMs: 10, durationMs: 10 },
  ]);
});
void test('unrecognized structured replies do not produce a partial timing sample or expose nested fields', async () => {
  const unknown = [
    { type: 'text', text: 'partial-canary' },
    { type: 'thinking', thinking: 'private-canary' },
  ];
  const message = chunk({ content: unknown }) + complete;
  const clock = new OutputClock(() => 5);
  const stream = new StreamMeter(clock);
  assert.ok(stream.add(message).includes('partial-canary'));
  assert.equal(clock.values(null).text, null);
  const readings: ClientReading[] = [];
  const meter = createClientMeter({
    consent: () => true,
    now: () => 0,
    record: (value) => readings.push(value),
  });
  const fragments: string[] = [];
  await observedChat(
    async () => sse(message),
    (text) => fragments.push(text),
    new AbortController().signal,
    meter,
  );
  assert.deepEqual(fragments, []);
  assert.equal(readings[0]?.outcome, 'empty');
  assert.equal(readings[0]?.firstTextMs, null);
});

void test('Playground accepts the output catalog without loading the engine or Node platform bindings', async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(import.meta.resolve('@gyblos/gateway/view'))],
    platform: 'browser',
    bundle: true,
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const adapter = Object.keys(bundle.metafile.inputs).filter((file) =>
    file.includes('engine-openai/'),
  );
  assert.equal(adapter.length, 1);
  assert.ok(adapter[0]?.endsWith('engine-openai/src/constants.ts'));
});
