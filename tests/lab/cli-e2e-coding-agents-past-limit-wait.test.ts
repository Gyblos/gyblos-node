import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 65;

codingAgentScenario({
  name: 'a silent wait at the limit per minute',
  timeoutMs: 270_000,
  perMinute: 30,
  pauseMs: 65_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run]) => assertStepLog(run!, STEPS),
});
