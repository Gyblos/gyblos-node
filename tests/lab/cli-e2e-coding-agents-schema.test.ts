import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { AGENT_BENCH, agentBench } from '../support/coding-agents/bench';
import { scriptedEngine, taskFinished } from '../support/coding-agents/engine';
import {
  asked,
  script,
  STEPS,
  TIMEOUT_MS,
} from '../support/coding-agents/options';
import {
  assertStepLog,
  codingAgentScenario,
  skipped,
} from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};
const SCHEMA_FILE = 'schema.json';
const closing = (task: string) =>
  JSON.stringify({ answer: taskFinished(task) });
const writeSchema = (cwd: string) =>
  writeFile(join(cwd, SCHEMA_FILE), JSON.stringify(SCHEMA));
const withSchema = ([command, ...rest]: readonly string[], cwd: string) => [
  command!,
  '--output-schema',
  join(cwd, SCHEMA_FILE),
  ...rest,
];
const { codex } = CODING_AGENTS;
codingAgentScenario(
  {
    name: 'an answer that follows a JSON schema, with tools',
    timeoutMs: TIMEOUT_MS,
    offer: ['options = ["json_schema", "json_with_tools"]'],
    prepareTask: writeSchema,
    args: withSchema,
    closing,
    script,
    check: ([run], _measured, bench) => {
      assertStepLog(run!, STEPS);
      const bodies = asked(bench.engine.seen);
      assert.equal(bodies.length, STEPS + 1);
      for (const { response_format } of bodies) {
        const { json_schema } = response_format as {
          json_schema: { schema: unknown };
        };
        assert.deepEqual(json_schema.schema, SCHEMA);
      }
      assert.ok(run!.stdout.includes(closing('1')));
    },
  },
  [codex],
);

void test(
  'codex: a JSON schema that no seller offers ends with the reason and no charge',
  { skip: skipped(codex), timeout: AGENT_BENCH.caseMs },
  async () => {
    const bench = await agentBench(codex, {
      engine: (stepsDone) => scriptedEngine({ script, closing }, stepsDone),
      prepareTask: writeSchema,
      args: withSchema,
    });
    try {
      const run = await bench.run('1', TIMEOUT_MS);
      assert.equal(run.timedOut, false, run.output.slice(-1500));
      assert.notEqual(run.code, 0);
      assert.match(run.output, /JSON output/);
      assert.deepEqual(asked(bench.engine.seen), []);
      assert.equal(await bench.money(), 0n);
    } finally {
      await bench.close();
    }
  },
);
