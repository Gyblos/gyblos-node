import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 140;

codingAgentScenario({
  name: 'one session of 140 steps',
  timeoutMs: 270_000,
  pauseMs: 60_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run], measured, bench) => {
    assertStepLog(run!, STEPS);
    assert.equal(measured.engineCalls, STEPS + 1);
    assertToolResults(bench, STEPS);
  },
});
