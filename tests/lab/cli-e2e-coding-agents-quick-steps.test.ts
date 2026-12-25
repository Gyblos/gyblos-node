import assert from 'node:assert/strict';

import { STRETCH } from '../support/coding-agents/measure';
import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 2 * STRETCH;
const STRETCH_MS = 72_000;

codingAgentScenario({
  name: '80 quick steps at more than 30 a minute',
  timeoutMs: 240_000,
  pauseMs: 5_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run], measured, bench) => {
    assertStepLog(run!, STEPS);
    assert.equal(measured.engineCalls, STEPS + 1);
    assertToolResults(bench, STEPS);
    const added = measured.addedPerStretchMs;
    assert.ok(
      added < STRETCH_MS,
      `Gyblos added ${added} ms to ${STRETCH} steps in a row`,
    );
  },
});
