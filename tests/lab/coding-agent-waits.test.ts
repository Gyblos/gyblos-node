import assert from 'node:assert/strict';
import test from 'node:test';

import type { GatewayRequest } from '../support/coding-agents/gateway';
import {
  limitNotTested,
  measureRun,
  waitsOfGyblos,
  type TimedCall,
} from '../support/coding-agents/measure';

const LIMIT_MS = 5_000;

const question = (
  startedAt: number,
  endedAt: number,
  row: Partial<GatewayRequest> = {},
): GatewayRequest => ({
  path: '/v1/chat/completions',
  body: 'Task-1',
  startedAt,
  endedAt,
  status: 200,
  ...row,
});
const call = (startedAt: number, endedAt: number): TimedCall => ({
  task: '1',
  compaction: false,
  startedAt,
  endedAt,
});
const run = (requests: GatewayRequest[], calls: readonly TimedCall[]) => {
  const measured = measureRun({ requests, outside: [] }, calls);
  return { measured, waits: waitsOfGyblos(measured, LIMIT_MS).join() };
};

void test('a tool that thinks for long on a slow machine is not a wait of Gyblos', () => {
  const { measured, waits } = run(
    [question(0, 24_391), question(29_722, 32_581)],
    [call(24_251, 24_251), call(31_052, 31_052)],
  );
  assert.equal(measured.toolBetweenStepsMs.max, 5331);
  assert.equal(measured.pauseMs.max, 6801);
  assert.equal(measured.addedPerStepMs.max, 2859);
  assert.equal(waits, '');
});

const first = [question(0, 1_000), call(500, 900)] as const;

void test('the time Gyblos adds to a step is a wait of Gyblos', () => {
  const { waits } = run(
    [first[0], question(1_100, 8_100)],
    [first[1], call(7_000, 8_000)],
  );
  assert.match(waits, /added 6000 ms/);
});

void test('a question the tool gives up on, and never reached the engine, is a wait of Gyblos', () => {
  const { waits } = run(
    [
      first[0],
      question(1_100, 31_100, { closedByTool: true }),
      question(31_200, 31_900),
    ],
    [first[1], call(31_300, 31_800)],
  );
  assert.match(waits, /held a question 30000 ms/);
});

void test('the pause of a tool after a refusal is a wait of Gyblos', () => {
  const { waits } = run(
    [
      first[0],
      question(1_100, 1_200, { status: 503 }),
      question(31_200, 31_900),
    ],
    [first[1], call(31_300, 31_800)],
  );
  assert.match(waits, /30000 ms after a refusal/);
});

const paced = (everyMs: number) => {
  const starts = Array.from({ length: 81 }, (_, step) => step * everyMs);
  const { measured, waits } = run(
    starts.map((at) => question(at, at + everyMs - 1)),
    starts.map((at) => call(at + everyMs - 1, at + everyMs - 1)),
  );
  assert.equal(waits, '');
  return measured;
};

void test('the busiest minute is counted wherever the minutes of the seller begin', () => {
  assert.equal(paced(750).busiestMinute, 41);
  const queued = paced(73_842 / 40);
  assert.equal(queued.busiestMinute, 32);
  assert.equal(limitNotTested(queued, 30), undefined);
  assert.equal(measureRun({ requests: [], outside: [] }, []).busiestMinute, 0);
});

void test('fewer than 30 questions a minute is said with the longest wait, and is not a failure', () => {
  assert.equal(paced(2_050).busiestMinute, 29);
  assert.match(
    limitNotTested(paced(2_050), 30) ?? '',
    /^NOT TESTED: .* 29 questions .* up to 2049 ms/,
  );
});
