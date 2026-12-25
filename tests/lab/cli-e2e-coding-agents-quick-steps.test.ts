import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 80;
const STEP_MS = 60_000 / 30;

codingAgentScenario({
  name: '80 quick steps at more than 30 a minute',
  timeoutMs: 240_000,
  pauseMs: 5_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run], measured, bench) => {
    assertStepLog(run!, STEPS);
    assert.equal(measured.engineCalls, STEPS + 1);
    assertToolResults(bench, STEPS);
    const added = measured.addedPerStepMs.median;
    assert.ok(added < STEP_MS, `Gyblos added ${added} ms to a normal step`);
  },
});
