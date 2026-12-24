import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const FILE = Array.from(
  { length: 800 },
  (_, line) => `export const value${line} = ${line};\n`,
).join('');
const STEPS = 2;

codingAgentScenario({
  name: 'a file longer than 4,096 tokens in one tool call',
  timeoutMs: 120_000,
  script: (step) => {
    if (step === 1)
      return `cat > long.ts <<'END'\n${FILE}END\n${logStep(step)}`;
    return step <= STEPS ? logStep(step) : undefined;
  },
  check: async ([run], _measured, { engine }) => {
    assert.equal(await readFile(join(run!.cwd, 'long.ts'), 'utf8'), FILE);
    assertStepLog(run!, STEPS);
    assert.ok(engine.calls[0]!.output > 4096);
  },
});
