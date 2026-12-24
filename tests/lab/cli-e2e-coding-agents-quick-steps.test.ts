import assert from 'node:assert/strict';

import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STRETCH = 40;
const STEPS = 2 * STRETCH;
const MINUTE_MS = 60_000;

codingAgentScenario({
  name: '40 quick steps in under a minute, twice in a row',
  timeoutMs: 240_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run], _measured, { engine }) => {
    assertStepLog(run!, STEPS);
    const stretches = engine.calls
      .slice(STRETCH)
      .map((call, index) => call.startedAt - engine.calls[index]!.startedAt);
    const slowest = Math.round(Math.max(...stretches));
    assert.ok(slowest < MINUTE_MS, `40 steps took ${slowest} ms`);
  },
});
