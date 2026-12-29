import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createInteractions } from '@gyblos/gateway/interactions';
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
  guest.allow();
  await play(guest);
  await guest.flush();
  await client.flush();
  assert.equal(bodies.length, 0);
  client.allow();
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
  client.allow();
  await pending;
  await client.flush();
  assert.equal(bodies.length, 1);
});
