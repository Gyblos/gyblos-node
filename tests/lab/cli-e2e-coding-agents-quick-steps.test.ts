import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STRETCH = 40;
const STEPS = 2 * STRETCH;
const STRETCH_MS = 72_000;
const PAUSE_MS = 5_000;

codingAgentScenario({
  name: '80 quick steps at more than 30 a minute',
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
    assert.ok(slowest < STRETCH_MS, `${STRETCH} steps took ${slowest} ms`);
    const pause = measured.pauseMs.max;
    assert.ok(pause < PAUSE_MS, `A pause of ${pause} ms between two steps`);
  },
});
