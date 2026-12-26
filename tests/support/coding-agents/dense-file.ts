import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { assertStepLog, codingAgentScenario, logStep } from './scenarios';
import { CODING_AGENTS } from './tools';

const BYTES = 40_000;
const PIECES = 2;

export const denseNumber = (index: number, salt: number) =>
  String((index * 7919 + salt * 104729) % 1_000_003);
export const denseRows = (row: (index: number) => string) => {
  let text = '';
  for (let index = 0; text.length < BYTES; index++) text += row(index);
  return text;
};

const write = (name: string, text: string, step: number) =>
  `cat >> ${name} <<'END'\n${text}END\n${logStep(step)}`;
const halves = (text: string) => {
  const middle = text.indexOf('\n', text.length / 2) + 1;
  return [text.slice(0, middle), text.slice(middle)];
};

const csv = [CODING_AGENTS.codex, CODING_AGENTS.pi];
const svg = Object.values(CODING_AGENTS).filter(
  (agent) => !csv.includes(agent),
);
export const DENSE_FILES = {
  CSV: { name: 'rows.csv', complete: csv, truncated: svg },
  SVG: { name: 'drawing.svg', complete: svg, truncated: csv },
} as const;

export function denseFileScenarios(
  { name, complete, truncated }: (typeof DENSE_FILES)[keyof typeof DENSE_FILES],
  text: string,
) {
  codingAgentScenario(
    {
      name: `${name} of ${text.length} bytes in one tool call`,
      timeoutMs: 120_000,
      charactersPerToken: 2,
      script: (step) => (step === 1 ? write(name, text, step) : undefined),
      check: async ([run], _measured, { engine }) => {
        assert.equal(await readFile(join(run!.cwd, name), 'utf8'), text);
        assertStepLog(run!, 1);
        assert.equal(engine.calls.length, 2);
        assert.ok(engine.calls[0]!.output > BYTES / 2);
      },
    },
    complete,
  );
  codingAgentScenario(
    {
      name: `${name} cut by length costs what arrived`,
      timeoutMs: 120_000,
      charactersPerToken: 1,
      mayStop: true,
      script: (step, cuts) => {
        if (step > PIECES) return undefined;
        return write(name, cuts ? halves(text)[step - 1]! : text, step);
      },
      check: async ([run], _measured, { engine }) => {
        if (engine.calls.length > 1) {
          assert.ok(run!.finished);
          assert.equal(await readFile(join(run!.cwd, name), 'utf8'), text);
          assertStepLog(run!, PIECES);
        }
        assert.equal(engine.calls.filter((call) => call.cut).length, 1);
      },
    },
    truncated,
  );
}
