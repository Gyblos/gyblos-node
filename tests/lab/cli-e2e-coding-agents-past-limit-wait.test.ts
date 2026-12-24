import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 50;

codingAgentScenario({
  name: 'four sessions past 120 questions in a minute',
  timeoutMs: 270_000,
  pauseMs: 65_000,
  tasks: ['1', '2', '3', '4'],
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: (runs) => {
    for (const run of runs) assertStepLog(run, STEPS);
  },
});
