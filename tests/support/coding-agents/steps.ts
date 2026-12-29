import assert from 'node:assert/strict';

import {
  assertStepLog,
  assertToolResults,
  logStep,
  type AgentScenario,
} from './scenarios';

const STEPS = 10;
const LIMITED_STEPS = 4;
const REFUSED_STEPS = [2, 3, 3];

export const TOOL_STEPS: AgentScenario = {
  name: 'ten tool steps in a row',
  timeoutMs: 120_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run], measured, bench) => {
    assertStepLog(run!, STEPS);
    assert.equal(measured.engineCalls, STEPS + 1);
    assertToolResults(bench, STEPS);
  },
};

export const PROVIDER_LIMIT: AgentScenario = {
  name: 'the provider of the seller answers 429 in the middle of the task',
  timeoutMs: 150_000,
  script: (step) => (step <= LIMITED_STEPS ? logStep(step) : undefined),
  limited: (step, refused) => REFUSED_STEPS[refused] === step,
  check: ([run], measured, bench) => {
    assertStepLog(run!, LIMITED_STEPS);
    assert.equal(measured.engineCalls, LIMITED_STEPS + 1);
    assert.deepEqual(
      bench.engine.refusals.map(({ step }) => step),
      REFUSED_STEPS,
    );
  },
};
