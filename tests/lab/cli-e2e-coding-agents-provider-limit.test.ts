import assert from 'node:assert/strict';

import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const STEPS = 4;
const REFUSED_STEPS = [2, 3, 3];

const { claude, codex, opencode } = CODING_AGENTS;
codingAgentScenario(
  {
    name: 'the provider of the seller answers 429 in the middle of the task',
    timeoutMs: 150_000,
    script: (step) => (step <= STEPS ? logStep(step) : undefined),
    limited: (step, refused) => REFUSED_STEPS[refused] === step,
    check: ([run], measured, bench) => {
      assertStepLog(run!, STEPS);
      assert.equal(measured.engineCalls, STEPS + 1);
      assert.deepEqual(
        bench.engine.refusals.map(({ step }) => step),
        REFUSED_STEPS,
      );
    },
  },
  [claude, codex, opencode],
);
