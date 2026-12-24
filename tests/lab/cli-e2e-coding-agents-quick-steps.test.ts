import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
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
  check: ([run], measured, bench) => {
    assertStepLog(run!, STEPS);
    assert.equal(measured.engineCalls, STEPS + 1);
    assertToolResults(bench, STEPS);
    const { calls } = bench.engine;
    const stretches = calls
      .slice(STRETCH)
      .map((call, index) => call.startedAt - calls[index]!.startedAt);
    const slowest = Math.round(Math.max(...stretches));
    assert.ok(slowest < MINUTE_MS, `40 steps took ${slowest} ms`);
  },
});
