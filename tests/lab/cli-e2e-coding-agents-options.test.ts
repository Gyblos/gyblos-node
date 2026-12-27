import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { AGENT_BENCH, agentBench } from '../support/coding-agents/bench';
import {
  scriptedEngine,
  taskFinished,
  taskOf,
} from '../support/coding-agents/engine';
import {
  assertStepLog,
  codingAgentScenario,
  logStep,
  skipped,
} from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const STEPS = 3;
const TIMEOUT_MS = 120_000;
const SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};
const SCHEMA_FILE = 'schema.json';
const script = (step: number) => (step <= STEPS ? logStep(step) : undefined);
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
type Body = Record<string, unknown>;
const asked = (seen: readonly { body: string }[]) =>
  seen
    .filter(({ body }) => taskOf(body))
    .map(({ body }): Body => JSON.parse(body));

const { codex, opencode, claude, pi } = CODING_AGENTS;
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
