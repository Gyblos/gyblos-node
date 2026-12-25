import assert from 'node:assert/strict';

import { limitNotTested } from './measure';
import {
  assertStepLog,
  assertToolResults,
  codingAgentScenario,
  logStep,
} from './scenarios';
import type { CodingAgent } from './tools';

const STEPS = 80;
const ENOUGH_MS = 150_000;
const PER_MINUTE = 30;

export function quickStepsScenario(agent: CodingAgent) {
  let began = 0;
  let stopped = false;

  codingAgentScenario(
    {
      name: '80 quick steps at more than 30 a minute',
      timeoutMs: 240_000,
      script: (step) => {
        if (step === 1) {
          began = performance.now();
          stopped = false;
        }
        if (step > STEPS) return undefined;
        stopped ||= performance.now() - began >= ENOUGH_MS;
        return stopped ? undefined : logStep(step);
      },
      check: ([run], measured, bench) => {
        const steps = measured.engineCalls - 1;
        if (!stopped) assert.equal(steps, STEPS, 'The task ended early');
        assertStepLog(run!, steps);
        assertToolResults(bench, steps);
        assert.deepEqual(
          [measured.requests, measured.retries, measured.closedByTool],
          [steps + 1, 0, 0],
          'Every question is answered once',
        );
        return limitNotTested(measured, PER_MINUTE);
      },
    },
    [agent],
  );
}
