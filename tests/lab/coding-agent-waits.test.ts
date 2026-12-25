import assert from 'node:assert/strict';
import test from 'node:test';

import type { GatewayRequest } from '../support/coding-agents/gateway';
import {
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

void test('a slowdown of Gyblos over 40 steps is seen, and the time of the tool is not in it', () => {
  const stretch = (added: (step: number) => number, toolMs: number) => {
    const requests: GatewayRequest[] = [];
    const calls: TimedCall[] = [];
    let at = 0;
    for (let step = 0; step <= 80; step++) {
      const end = at + added(step);
      requests.push(question(at, end));
      calls.push(call(end, end));
      at = end + toolMs;
    }
    return run(requests, calls).measured.addedPerStretchMs;
  };
  assert.equal(
    stretch(() => 1_950, 100),
    78_000,
  );
  assert.equal(
    stretch((step) => (step <= 41 ? 1_100 : 4_800), 100),
    188_300,
  );
  assert.equal(
    stretch(() => 1_200, 6_000),
    48_000,
  );
});
