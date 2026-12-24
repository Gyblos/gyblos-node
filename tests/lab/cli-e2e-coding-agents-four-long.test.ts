import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 50;

codingAgentScenario({
  name: 'four sessions of 50 quick steps with one key',
  timeoutMs: 270_000,
  tasks: ['1', '2', '3', '4'],
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: (runs) => {
    for (const run of runs) assertStepLog(run, STEPS);
  },
});
