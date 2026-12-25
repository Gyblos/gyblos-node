import assert from 'node:assert/strict';

import { slowMachine } from '../support/coding-agents/measure';
import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 80;
const ENOUGH_MS = 150_000;
const PER_MINUTE = 30;
let began = 0;

codingAgentScenario({
  name: '80 quick steps at more than 30 a minute',
  timeoutMs: 240_000,
  script: (step) => {
    if (step === 1) began = performance.now();
    return step <= STEPS && performance.now() - began < ENOUGH_MS
      ? logStep(step)
      : undefined;
  },
  check: ([run], measured, bench) => {
    const steps = measured.engineCalls - 1;
    assert.ok(steps > 0 && steps <= STEPS);
    assertStepLog(run!, steps);
    assertToolResults(bench, steps);
    assert.deepEqual(
      [measured.requests, measured.retries, measured.closedByTool],
      [steps + 1, 0, 0],
      'Every question is answered once',
    );
    return slowMachine(measured.busiestMinute, PER_MINUTE);
  },
});
