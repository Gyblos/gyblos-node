import assert from 'node:assert/strict';
import test from 'node:test';

import { cliWords } from './cli-e2e-coverage-manifest';
import {
  undeclaredCommandTableIssues,
  type CliArgumentTable,
} from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';

void test('an exported command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export const NOTE_COMMANDS = { ADD: 'note' } as const;\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a command table exported through a destructuring declaration is reported', () => {
  const sources = new Map([
    [
      FILE,
      "export const { NOTE_COMMANDS } = { NOTE_COMMANDS: { ADD: 'note' } };\n",
    ],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a command table declared inside a function is reported', () => {
  const sources = new Map([
    [
      FILE,
      "export function run() {\n  const NOTE_COMMANDS = { ADD: 'note' };\n  return NOTE_COMMANDS;\n}\n",
    ],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a command table held in a constant that is not exported is reported too', () => {
  const sources = new Map([
    [FILE, "const NOTE_COMMANDS = { ADD: 'note' } as const;\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a command table the coverage check derives passes', () => {
  const sources = new Map([
    [FILE, "export const NOTE_COMMANDS = { ADD: 'note' } as const;\n"],
  ]);
  const derived = [{ name: 'NOTE_COMMANDS', file: FILE }];
  assert.deepEqual(undeclaredCommandTableIssues(sources, derived, []), []);
});

void test('a nested declaration that reuses a derived table name in its owner file is reported', () => {
  const sources = new Map([
    [
      FILE,
      "export const NOTE_COMMANDS = { ADD: 'note' } as const;\nexport function run() {\n  const NOTE_COMMANDS = { HIDDEN: 'hidden' };\n  return NOTE_COMMANDS;\n}\n",
    ],
  ]);
  const derived = [{ name: 'NOTE_COMMANDS', file: FILE }];
  assert.equal(undeclaredCommandTableIssues(sources, derived, []).length, 1);
});

void test('a derived table declared twice at the top level of its owner file is reported at both declarations', () => {
  const sources = new Map([
    [
      FILE,
      "export const NOTE_COMMANDS = { ADD: 'note' } as const;\nexport const NOTE_COMMANDS = { ADD: 'note' } as const;\n",
    ],
  ]);
  const derived = [{ name: 'NOTE_COMMANDS', file: FILE }];
  assert.equal(undeclaredCommandTableIssues(sources, derived, []).length, 2);
});

void test('a derived table declared with let in its owner file is reported', () => {
  const sources = new Map([
    [FILE, "export let NOTE_COMMANDS = { ADD: 'note' };\n"],
  ]);
  const derived = [{ name: 'NOTE_COMMANDS', file: FILE }];
  assert.equal(undeclaredCommandTableIssues(sources, derived, []).length, 1);
});

void test('a reviewed exemption passes, and a name that is not a command table passes', () => {
  const sources = new Map([
    [
      FILE,
      "export const UPDATE_COMMANDS = { seller: 'gyblos seller update' };\nexport const NOTE_WORDS = { ADD: 'note' };\n",
    ],
  ]);
  const exempt = [
    {
      name: 'UPDATE_COMMANDS',
      file: FILE,
      reason: 'Display strings for the update prompt, not a dispatch table.',
    },
  ];
  assert.deepEqual(undeclaredCommandTableIssues(sources, [], exempt), []);
});

void test('a nested value of an argument table counts as a word of the CLI', () => {
  const table: CliArgumentTable = {
    name: 'NESTED',
    file: FILE,
    values: { group: { inner: 'zz-nested-word' } },
    reason: 'A nested argument table for the word test, not a command.',
  };
  assert.equal(cliWords([table]).has('zz-nested-word'), true);
});

void test('a command table exemption with a reason shorter than the minimum is reported', () => {
  const sources = new Map([
    [
      FILE,
      "export const UPDATE_COMMANDS = { seller: 'gyblos seller update' };\n",
    ],
  ]);
  const exempt = [{ name: 'UPDATE_COMMANDS', file: FILE, reason: 'too short' }];
  assert.equal(undeclaredCommandTableIssues(sources, [], exempt).length, 1);
});

void test('a class static property named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [
      FILE,
      "export class Note {\n  static NOTE_COMMANDS = { ADD: 'note' };\n}\n",
    ],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('an enum named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export enum NOTE_COMMANDS { ADD = 'note' }\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a namespace named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export namespace NOTE_COMMANDS { export const ADD = 'note'; }\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a class named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export class NOTE_COMMANDS { static ADD = 'note'; }\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('an import alias named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "import { HIDDEN_TABLE as NOTE_COMMANDS } from './hidden';\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a namespace import named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "import * as NOTE_COMMANDS from './hidden';\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('an import-equals named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "import NOTE_COMMANDS = require('./hidden');\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a class expression named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export const T = class NOTE_COMMANDS { static ADD = 'note'; };\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a function expression named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, 'export const f = function NOTE_COMMANDS() {};\n'],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a function declaration named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([[FILE, 'export function NOTE_COMMANDS() {}\n']]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('a parameter named as a command table the coverage check does not derive is reported', () => {
  const sources = new Map([
    [FILE, "export function f(NOTE_COMMANDS = { ADD: 'note' }) {}\n"],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
});

void test('an import of a command table that an owner declares is not reported', () => {
  const sources = new Map([
    [FILE, "import { RPC_COMMANDS } from './constants';\n"],
  ]);
  const derived = [
    { name: 'RPC_COMMANDS', file: 'apps/node/src/constants.ts' },
  ];
  assert.equal(undeclaredCommandTableIssues(sources, derived, []).length, 0);
});

void test('an import of a command table from a package outside apps/node is not reported, because it is out of scope', () => {
  const sources = new Map([
    [
      FILE,
      "import { CHAT_TABLE as CHAT_COMMANDS } from '@gyblos/buyer/constants';\n",
    ],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 0);
});
