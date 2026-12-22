import assert from 'node:assert/strict';
import test from 'node:test';

import { executeBuyerFree } from '@gyblos/buyer/free-execution';
import { toTelemetryRecord } from '@gyblos/core/telemetry';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  TELEMETRY_EVENTS,
  type TelemetryEvent,
} from '@gyblos/protocol/telemetry';
import { REQUEST_TIMING_MARKS } from '@gyblos/runtime/constants';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { freeSellerFixture } from './support/free-seller';
import { streamResult } from './support/free-stream-seller';
import { localTelemetry } from './support/local-telemetry';

function manualClock() {
  const clock = { now: 0 };
  return { clock, read: () => clock.now };
}

async function fixture() {
  const source = await freeSellerFixture();
  const request = await source.request();
  const telemetry = localTelemetry();
  return {
    input: {
      messages: request.input.messages,
      maxTokens: request.input.maxTokens,
    },
    telemetry,
    dependencies: {
      telemetry: {
        ...telemetry,
        buyerNodeId: request.quote.offer.buyerNodeId,
        selection: request.input.selection,
      },
      select: async () => ({
        nodeId: request.quote.offer.nodeId,
        quote: request.quote,
      }),
    },
  };
}

function terminal(events: readonly TelemetryEvent[]) {
  const last = events.at(-1);
  assert.ok(last);
  assert.deepEqual(toTelemetryRecord(last), last);
  return last;
}

void test('the request timer reads the elapsed time to a mark without changing the record', () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  assert.equal(timer.elapsedTo(REQUEST_TIMING_MARKS.FIRST_TEXT), undefined);
  clock.now = 412.7;
  timer.mark(REQUEST_TIMING_MARKS.FIRST_TEXT);
  clock.now = 900;
  assert.equal(timer.elapsedTo(REQUEST_TIMING_MARKS.FIRST_TEXT), 412);
  assert.equal(timer.elapsedTo(REQUEST_TIMING_MARKS.START), 0);
  assert.equal(timer.seal('STEP_OK')?.firstTextMs, 412);
  assert.equal(timer.elapsedTo(REQUEST_TIMING_MARKS.FIRST_TEXT), 412);
});

void test('a failed clock reads no elapsed time', () => {
  let calls = 0;
  const timer = createRequestTimer(() => {
    if (++calls > 1) throw new Error('clock');
    return 0;
  });
  timer.mark(REQUEST_TIMING_MARKS.FIRST_TEXT);
  assert.equal(timer.elapsedTo(REQUEST_TIMING_MARKS.FIRST_TEXT), undefined);
});

void test('the buyer completion carries the end-to-end time to the first answer text', async () => {
  const { input, telemetry, dependencies } = await fixture();
  const { clock, read } = manualClock();
  await runWithRequestTimer(createRequestTimer(read), () =>
    executeBuyerFree(
      input,
      {
        ...dependencies,
        execute: async (_winner, _request, _signal, onDelta) => {
          clock.now = 1250;
          await onDelta?.('an');
          clock.now = 3000;
          await onDelta?.('swer');
          return streamResult();
        },
      },
      undefined,
      async () => {},
    ),
  );
  const completed = terminal(telemetry.events);
  assert.equal(completed.type, TELEMETRY_EVENTS.COMPLETED);
  assert.equal(Reflect.get(completed, 'firstTextMs'), 1250);
});

void test('a buyer completion without streaming carries no time to first text even when the attempt marked it', async () => {
  const { input, telemetry, dependencies } = await fixture();
  const timer = createRequestTimer(manualClock().read);
  await runWithRequestTimer(timer, () =>
    executeBuyerFree(
      input,
      {
        ...dependencies,
        execute: async () => {
          timer.mark(REQUEST_TIMING_MARKS.FIRST_TEXT);
          return streamResult();
        },
      },
      undefined,
    ),
  );
  const completed = terminal(telemetry.events);
  assert.equal(completed.type, TELEMETRY_EVENTS.COMPLETED);
  assert.equal(completed.streaming, false);
  assert.equal(Object.hasOwn(completed, 'firstTextMs'), false);
});

void test('a buyer completion outside the buyer endpoint carries no time to first text', async () => {
  const { input, telemetry, dependencies } = await fixture();
  await executeBuyerFree(
    input,
    { ...dependencies, execute: async () => streamResult() },
    undefined,
    async () => {},
  );
  const completed = terminal(telemetry.events);
  assert.equal(completed.type, TELEMETRY_EVENTS.COMPLETED);
  assert.equal(Object.hasOwn(completed, 'firstTextMs'), false);
});

void test('a buyer failure carries the time to first text only when text was delivered', async () => {
  for (const delivered of [true, false]) {
    const { input, telemetry, dependencies } = await fixture();
    const { clock, read } = manualClock();
    await assert.rejects(
      runWithRequestTimer(createRequestTimer(read), () =>
        executeBuyerFree(
          input,
          {
            ...dependencies,
            execute: async (_winner, _request, _signal, onDelta) => {
              clock.now = 700;
              if (delivered) await onDelta?.('partial');
              throw new FreeClientError(FREE_EXECUTION_CODES.ENGINE, true);
            },
          },
          undefined,
          async () => {},
        ),
      ),
    );
    const failed = terminal(telemetry.events);
    assert.equal(failed.type, TELEMETRY_EVENTS.FAILED);
    assert.equal(
      Reflect.get(failed, 'firstTextMs'),
      delivered ? 700 : undefined,
    );
  }
});

void test('core accepts the time to first text only on buyer completions and failures', async () => {
  const { input, telemetry, dependencies } = await fixture();
  await runWithRequestTimer(createRequestTimer(manualClock().read), () =>
    executeBuyerFree(
      input,
      {
        ...dependencies,
        execute: async (_winner, _request, _signal, onDelta) => {
          await onDelta?.('an');
          return streamResult();
        },
      },
      undefined,
      async () => {},
    ),
  );
  const completed = terminal(telemetry.events);
  assert.equal(Reflect.get(completed, 'firstTextMs'), 0);
  const firstToken = telemetry.events.find(
    (event) => event.type === TELEMETRY_EVENTS.FIRST_TOKEN,
  );
  assert.ok(firstToken);
  for (const invalid of [
    { ...completed, firstTextMs: -1 },
    { ...completed, firstTextMs: 1.5 },
    { ...completed, firstTextMs: '12' },
    { ...completed, role: 'seller', engineKind: 'ollama', firstTextMs: 12 },
  ])
    assert.throws(() => toTelemetryRecord(invalid as TelemetryEvent));
  const undeclared = { ...firstToken, firstTextMs: 12 } as TelemetryEvent;
  assert.equal(
    Object.hasOwn(toTelemetryRecord(undeclared), 'firstTextMs'),
    false,
  );
});
