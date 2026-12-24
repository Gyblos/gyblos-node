import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { assertStepLog, codingAgentScenario, logStep } from './scenarios';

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

export function denseFileScenarios(name: string, text: string) {
  codingAgentScenario({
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
  });
  codingAgentScenario({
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
  });
}
