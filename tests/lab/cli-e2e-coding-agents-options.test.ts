import assert from 'node:assert/strict';

import {
  asked,
  script,
  STEPS,
  TIMEOUT_MS,
} from '../support/coding-agents/options';
import {
  assertStepLog,
  codingAgentScenario,
} from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const { codex, opencode, claude, pi } = CODING_AGENTS;
codingAgentScenario(
  {
    name: 'a seller that lists every option gets none that the agent did not ask for',
    timeoutMs: TIMEOUT_MS,
    offer: [
      'options = ["temperature", "top_p", "seed", "json_object", "json_schema", "json_with_tools", "parallel_tool_calls"]',
    ],
    script,
    check: ([run], _measured, bench) => {
      assertStepLog(run!, STEPS);
      for (const body of asked(bench.engine.seen))
        for (const name of [
          'temperature',
          'top_p',
          'seed',
          'response_format',
          'parallel_tool_calls',
        ])
          assert.equal(Object.hasOwn(body, name), false, name);
    },
  },
  [codex, claude, pi, opencode],
);
