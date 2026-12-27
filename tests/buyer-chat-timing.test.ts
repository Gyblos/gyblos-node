import assert from 'node:assert/strict';
import test from 'node:test';

import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { createTurnTiming } from '@gyblos/node-app/buyer-chat-timing';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

const CANARY = 'PROMPT-CANARY-7741';
const ANSWER = 'synthetic answer';
const timing: DiagnosticTiming = {
  totalMs: 42,
  transport: 'iroh-direct',
  steps: [
    { phase: 'catalog', code: 'STEP_OK', durationMs: 3 },
    { phase: 'quote', code: 'STEP_OK', durationMs: 5, index: 1 },
    { phase: 'generation', code: 'STEP_OK', durationMs: 20 },
    { phase: 'rpc-read', code: 'STEP_OK', durationMs: 4, count: 2 },
  ],
};
const complete: ChatTurnResult = {
  status: CHAT_TURN_STATUSES.COMPLETE,
  text: ANSWER,
};

const run = async (options: {
  json?: boolean;
  timing?: ReturnType<typeof createTurnTiming>;
  turn?: ChatTurnResult;
  during?: DiagnosticTiming;
}) => {
  const output: string[] = [];
  const prompts: (string | undefined)[] = [CANARY, undefined];
  await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '0',
    request: globalThis.fetch,
    read: async () => prompts.shift(),
    write: (text) => output.push(text),
    json: options.json,
    timing: options.timing,
    turn: async () => {
      if (options.during !== undefined) options.timing?.deliver(options.during);
      return options.turn ?? complete;
    },
  });
  return output.join('');
};

const lastDocument = (text: string) =>
  JSON.parse(
    text
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .at(-1) ?? 'null',
  );

void test('a JSON answer carries the delivered request timing when timing was requested', async () => {
  const text = await run({
    json: true,
    timing: createTurnTiming(50),
    during: timing,
  });
  const document = lastDocument(text);
  assert.equal(document.ok, true);
  assert.deepEqual(document.data.timing, timing);
  assert.equal(text.includes(CANARY), false);
});

void test('a JSON answer without --timing keeps the same fields', async () => {
  const document = lastDocument(await run({ json: true }));
  assert.deepEqual(Object.keys(document.data).sort(), [
    'payment',
    'text',
    'usage',
  ]);
});

void test('a JSON answer reports timing as null when the request timing did not arrive in time', async () => {
  const document = lastDocument(
    await run({ json: true, timing: createTurnTiming(1) }),
  );
  assert.equal(document.data.timing, null);
});

void test('human output adds one timing summary line with the route and every recorded phase', async () => {
  const text = await run({ timing: createTurnTiming(50), during: timing });
  assert.equal(text.includes(CANARY), false);
  assert.ok(
    text
      .split('\n')
      .includes(
        'Timing: 42 ms total via iroh-direct; catalog 3 ms, quote #1 5 ms, generation 20 ms, rpc-read 4 ms (2×).',
      ),
  );
});

void test('human output reports the time to first text right after the total', async () => {
  const text = await run({
    timing: createTurnTiming(50),
    during: { ...timing, firstTextMs: 9 },
  });
  assert.ok(
    text
      .split('\n')
      .includes(
        'Timing: 42 ms total via iroh-direct; first text 9 ms; catalog 3 ms, quote #1 5 ms, generation 20 ms, rpc-read 4 ms (2×).',
      ),
  );
});

void test('human output without --timing has no timing line', async () => {
  const text = await run({});
  assert.equal(text.includes('Timing:'), false);
});

void test('an uncertain answer carries its failing close step in the JSON detail and summary line', async () => {
  const failed: DiagnosticTiming = {
    totalMs: 9,
    steps: [{ phase: 'close', code: 'STEP_FAILED', durationMs: 9 }],
  };
  const uncertain: ChatTurnResult = {
    status: CHAT_TURN_STATUSES.UNCERTAIN,
    code: 'UNKNOWN_TEST',
    neverSent: false,
  };
  const document = lastDocument(
    await run({
      json: true,
      timing: createTurnTiming(50),
      turn: uncertain,
      during: failed,
    }),
  );
  assert.equal(document.ok, false);
  assert.deepEqual(document.detail.timing, failed);

  const text = await run({
    timing: createTurnTiming(50),
    turn: uncertain,
    during: failed,
  });
  assert.ok(
    text.split('\n').includes('Timing: 9 ms total; close 9 ms STEP_FAILED.'),
  );
});

void test('a timing that arrives after its turn bound is dropped before the next turn begins', async () => {
  const timings = createTurnTiming(1);
  assert.equal(await timings.next(), undefined);
  timings.deliver(timing);
  assert.equal(await timings.next(), undefined);
});

void test('a turn that begins takes the timing delivered before its next call', async () => {
  const timings = createTurnTiming(50);
  timings.begin();
  timings.deliver(timing);
  assert.deepEqual(await timings.next(), timing);
});
