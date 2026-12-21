import assert from 'node:assert/strict';
import test from 'node:test';

import { PRIVATE_LOG_LIMITS } from '@gyblos/config';
import { markRequestLastByte } from '@gyblos/node/request-timing';
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
  type DiagnosticStepCode,
} from '@gyblos/runtime/constants';
import {
  diagnosticRecord,
  parseDiagnosticTiming,
  type DiagnosticTiming,
} from '@gyblos/runtime/diagnostics';
import {
  createRequestTimer,
  runWithRequestTimer,
  timedStep,
  type RequestTimer,
} from '@gyblos/runtime/request-timing';

function manualClock(start = 0) {
  const clock = { now: start };
  return { clock, read: () => clock.now };
}

function sealedTiming(
  timer: RequestTimer,
  code: DiagnosticStepCode,
): DiagnosticTiming {
  const timing = timer.seal(code);
  assert.ok(timing);
  return timing;
}

const CANARY = 'SYNTHETIC-CANARY-prompt-answer-address-endpoint';
const RECORD_ID = '3f2b8c1e-5d4a-4e6f-9a7b-8c9d0e1f2a3b';

void test('the sealed record derives dispatch, first byte, generation and close from marks', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  clock.now = 10;
  timer.mark('winner');
  clock.now = 15;
  timer.mark('dispatch');
  clock.now = 40;
  timer.mark('first-byte');
  clock.now = 100;
  timer.mark('last-byte');
  clock.now = 120;
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.equal(sealed.totalMs, 120);
  assert.deepEqual(sealed.steps, [
    { phase: 'dispatch', code: 'STEP_OK', durationMs: 5 },
    { phase: 'first-byte', code: 'STEP_OK', durationMs: 25 },
    { phase: 'generation', code: 'STEP_OK', durationMs: 60 },
    { phase: 'close', code: 'STEP_OK', durationMs: 20 },
  ]);
});

void test('a failure before the answer closes the record at the last mark with the failure code', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  clock.now = 7;
  timer.mark('winner');
  clock.now = 9;
  const sealed = sealedTiming(timer, 'STEP_FAILED');
  assert.deepEqual(sealed.steps, [
    { phase: 'close', code: 'STEP_FAILED', durationMs: 2 },
  ]);
  assert.equal(sealed.totalMs, 9);
});

void test('explicit steps keep their order and index, and tallies sum into one step with a count', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  timer.step('quote', 'STEP_OK', 4, { index: 1 });
  timer.step('quote', 'STEP_FAILED', 9, { index: 2 });
  timer.tally('rpc-read', 3);
  timer.tally('rpc-read', 5);
  timer.tally('rpc-read', 2);
  clock.now = 20;
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.deepEqual(sealed.steps.slice(0, 3), [
    { phase: 'quote', code: 'STEP_OK', durationMs: 4, index: 1 },
    { phase: 'quote', code: 'STEP_FAILED', durationMs: 9, index: 2 },
    { phase: 'rpc-read', code: 'STEP_OK', durationMs: 10, count: 3 },
  ]);
});

void test('the route is recorded once as a closed transport and relay label', () => {
  const { read } = manualClock();
  const timer = createRequestTimer(read);
  timer.route('relay', 'na1');
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.equal(sealed.transport, 'relay');
  assert.equal(sealed.relay, 'na1');
  assert.deepEqual(parseDiagnosticTiming(sealed), sealed);
});

void test('the sealed record reports the time to the first answer text from request start', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  clock.now = 10;
  timer.mark('winner');
  clock.now = 15;
  timer.mark('dispatch');
  clock.now = 40;
  timer.mark('first-byte');
  timer.mark('first-text');
  clock.now = 100;
  timer.mark('last-byte');
  clock.now = 120;
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.equal(sealed.firstTextMs, 40);
  assert.deepEqual(parseDiagnosticTiming(sealed), sealed);
});

void test('a timing without a first answer text reports no time to first text', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  clock.now = 10;
  timer.mark('winner');
  clock.now = 20;
  const sealed = sealedTiming(timer, 'STEP_FAILED');
  assert.equal(sealed.firstTextMs, undefined);
});

void test('a paid answer that delivered no text reports no time to first text', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  runWithRequestTimer(timer, () => {
    clock.now = 10;
    timer.mark('winner');
    clock.now = 15;
    timer.mark('dispatch');
    clock.now = 20;
    markRequestLastByte(false);
  });
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.equal(sealed.firstTextMs, undefined);
  assert.ok(sealed.steps.some((step) => step.phase === 'first-byte'));
  assert.ok(sealed.steps.some((step) => step.phase === 'generation'));
});

void test('marks, steps and routes after seal change nothing, and seal is idempotent', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  clock.now = 5;
  const first = sealedTiming(timer, 'STEP_OK');
  clock.now = 50;
  timer.mark('dispatch');
  timer.step('quote', 'STEP_OK', 99, { index: 1 });
  timer.route('direct');
  assert.deepEqual(timer.seal('STEP_FAILED'), first);
});

void test('timedStep records the outcome of the step and rethrows the same error', async () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  const failure = new Error('synthetic failure');
  await runWithRequestTimer(timer, async () => {
    clock.now = 2;
    assert.equal(
      await timedStep({ phase: 'catalog' }, async () => {
        clock.now = 6;
        return 'value';
      }),
      'value',
    );
    await assert.rejects(
      timedStep({ phase: 'channel-check' }, async () => {
        clock.now = 11;
        throw failure;
      }),
      (error: unknown) => error === failure,
    );
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    await assert.rejects(
      timedStep({ phase: 'channel-open' }, async () => {
        throw abort;
      }),
      (error: unknown) => error === abort,
    );
  });
  const sealed = sealedTiming(timer, 'STEP_OK');
  assert.deepEqual(sealed.steps.slice(0, 3), [
    { phase: 'catalog', code: 'STEP_OK', durationMs: 4 },
    { phase: 'channel-check', code: 'STEP_FAILED', durationMs: 5 },
    { phase: 'channel-open', code: 'STEP_ABORTED', durationMs: 0 },
  ]);
});

void test('without an ambient timer a timed step runs unchanged and its errors propagate', async () => {
  assert.equal(
    await timedStep({ phase: 'catalog' }, async () => 'value'),
    'value',
  );
  const failure = new Error('unrecorded');
  await assert.rejects(
    timedStep({ phase: 'catalog' }, async () => {
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
});

void test('concurrent requests keep their own timers in the ambient scope', async () => {
  const left = createRequestTimer(() => 0);
  const right = createRequestTimer(() => 0);
  await Promise.all([
    runWithRequestTimer(left, async () => {
      await timedStep({ phase: 'catalog' }, async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
    }),
    runWithRequestTimer(right, async () => {
      await timedStep({ phase: 'quote-winner' }, async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
    }),
  ]);
  assert.deepEqual(
    sealedTiming(left, 'STEP_OK').steps.map((step) => step.phase),
    ['catalog', 'close'],
  );
  assert.deepEqual(
    sealedTiming(right, 'STEP_OK').steps.map((step) => step.phase),
    ['quote-winner', 'close'],
  );
});

void test('parsing keeps only the closed envelope fields and rejects values that are not tokens', () => {
  const valid = {
    totalMs: 12,
    transport: 'direct',
    steps: [{ phase: 'catalog', code: 'STEP_OK', durationMs: 3, index: 1 }],
    [CANARY]: 'must not survive',
  };
  const parsed = parseDiagnosticTiming(valid);
  assert.deepEqual(parsed, {
    totalMs: 12,
    transport: 'direct',
    steps: [{ phase: 'catalog', code: 'STEP_OK', durationMs: 3, index: 1 }],
  });
  assert.equal(JSON.stringify(parsed).includes(CANARY), false);
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      steps: [
        { phase: `${CANARY} with spaces`, code: 'STEP_OK', durationMs: 0 },
      ],
    }),
    undefined,
  );
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      transport: 'https://relay.example/path',
      steps: [],
    }),
    undefined,
  );
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      steps: Array.from({ length: 65 }, () => ({
        phase: 'quote',
        code: 'STEP_OK',
        durationMs: 0,
      })),
    }),
    undefined,
  );
  assert.equal(parseDiagnosticTiming({ totalMs: -1, steps: [] }), undefined);
});

void test('a step whose value reports failure is recorded as failed without throwing', async () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  await runWithRequestTimer(timer, async () => {
    const value = await timedStep(
      { phase: 'quote-winner', failed: (winner) => winner === undefined },
      async () => {
        clock.now = 4;
        return undefined;
      },
    );
    assert.equal(value, undefined);
  });
  assert.deepEqual(sealedTiming(timer, 'STEP_OK').steps.slice(0, 1), [
    { phase: 'quote-winner', code: 'STEP_FAILED', durationMs: 4 },
  ]);
});

void test('a request with many steps still fits one private log record', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  for (let index = 1; index <= 60; index += 1) {
    clock.now += 1;
    timer.step('quote', 'STEP_FAILED', 999, { index });
  }
  clock.now = 100;
  const record = diagnosticRecord({
    schema: DIAGNOSTIC_FORMAT.schema,
    id: RECORD_ID,
    at: '2026-12-18T10:00:00.000Z',
    version: 'test',
    level: DIAGNOSTIC_LEVELS.WARN,
    component: 'buyer-http',
    operation: 'chat',
    phase: 'execute',
    correlationId: RECORD_ID,
    code: 'STEP_FAILED',
    outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
    cause: DIAGNOSTIC_CAUSES.UNKNOWN,
    durationMs: 100,
    timing: timer.seal('STEP_FAILED'),
  });
  assert.ok(record);
  assert.ok(
    Buffer.byteLength(`${JSON.stringify(record)}\n`) <=
      PRIVATE_LOG_LIMITS.recordBytes,
  );
  assert.ok(record.timing);
  assert.ok(record.timing.steps.length <= DIAGNOSTIC_FORMAT.maxTimingSteps);
  assert.equal(record.timing.steps.at(-1)?.phase, 'close');
});

void test('a timing of more than twenty-four steps is dropped by the parser', () => {
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      steps: Array.from({ length: 25 }, () => ({
        phase: 'quote',
        code: 'STEP_OK',
        durationMs: 0,
      })),
    }),
    undefined,
  );
});

void test('a timing carries only catalog phases, step codes and relays', () => {
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      steps: [{ phase: 'api.example.com', code: 'STEP_OK', durationMs: 1 }],
    }),
    undefined,
  );
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      steps: [{ phase: 'quote', code: 'relay.example.com', durationMs: 1 }],
    }),
    undefined,
  );
  assert.equal(
    parseDiagnosticTiming({
      totalMs: 1,
      relay: 'relay.example.com',
      steps: [],
    }),
    undefined,
  );
});

void test('a failing clock cannot throw into the request: the timer seals to no timing', () => {
  const timer = createRequestTimer(() => {
    throw new Error('synthetic clock failure');
  });
  timer.mark('winner');
  timer.step('quote', 'STEP_OK', 1, { index: 1 });
  timer.route('direct');
  assert.equal(timer.seal('STEP_OK'), undefined);
});
