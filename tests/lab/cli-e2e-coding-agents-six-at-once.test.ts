import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 3;

codingAgentScenario({
  name: 'six sessions at once with one key',
  timeoutMs: 180_000,
  addedMs: 20_000,
  answerMs: 500,
  tasks: ['1', '2', '3', '4', '5', '6'],
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: (runs, measured, bench) => {
    for (const run of runs) assertStepLog(run, STEPS);
    assert.equal(measured.engineCalls, runs.length * (STEPS + 1));
    assertToolResults(bench, STEPS);
  },
});
