import assert from 'node:assert/strict';
import test from 'node:test';

import { scanLiterals } from './cli-literal-scan';
import { argumentTableIssues, literalWordIssues } from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const WORDS: ReadonlySet<string> = new Set(['seller', 'status', 'close']);

function issuesFor(source: string): string[] {
  return literalWordIssues(new Map([[FILE, source]]), WORDS, [], []);
}

void test('a command word registered as a map key with set is reported', () => {
  assert.equal(issuesFor("routes.set('seller', run);\n").length, 1);
});

void test('a command word tested with the in operator is reported', () => {
  assert.equal(issuesFor("if ('status' in routes) run();\n").length, 1);
});

void test('a command word checked with hasOwnProperty is reported', () => {
  assert.equal(issuesFor("routes.hasOwnProperty('close');\n").length, 1);
});

void test('a command word read with Reflect.get is reported', () => {
  assert.equal(issuesFor("Reflect.get(routes, 'close');\n").length, 1);
});

void test('a non-word string tested as the receiver of startsWith against an argument is reported', () => {
  assert.equal(
    issuesFor("if ('promote'.startsWith(args[0])) run();\n").length,
    1,
  );
});

void test('an argv match with includes is a lookup, not a comparison', () => {
  const holders = scanLiterals(
    FILE,
    "if (args.includes('promote')) run();\n",
    WORDS,
    [],
  ).map((hit) => hit.holder);
  assert.deepEqual(holders, ['lookup']);
});

void test('argv mapped with a callback stays argv', () => {
  assert.equal(
    issuesFor("if (args.map((s) => s.trim()).includes('promote')) run();\n")
      .length,
    1,
  );
});

void test('a word held by an element of a property is named by its element holder', () => {
  const holders = scanLiterals(
    FILE,
    "state.routes[0] = 'seller';\n",
    WORDS,
    [],
  ).map((hit) => hit.holder);
  assert.deepEqual(holders, ['state.routes[]']);
});

void test('every word of an inline set iterated with for...of is reported', () => {
  assert.equal(
    issuesFor("for (const c of new Set(['close'])) run(c);\n").length,
    1,
  );
});

void test('a named list declared again in another function is still followed', () => {
  const issues = issuesFor(
    "function a() { const KNOWN: string[] = []; return KNOWN; }\nfunction b() { const KNOWN = ['promote']; if (KNOWN.includes(args[0])) run(); }\n",
  );
  assert.equal(issues.filter((issue) => /'promote'/.test(issue)).length, 1);
});

void test('a word nested in an array inside an argument table is reported', () => {
  const issues = argumentTableIssues(
    [
      {
        name: 'NESTED',
        file: 'apps/node/src/constants.ts',
        reason: 'A nested list of values that are not commands at all.',
        values: { modes: ['seller'] },
      },
    ],
    new Set(['seller']),
  );
  assert.equal(issues.length, 1);
});

void test('a command word written with Reflect.set, Reflect.has or Reflect.deleteProperty is reported', () => {
  assert.equal(issuesFor("Reflect.set(routes, 'close', run);\n").length, 1);
  assert.equal(issuesFor("Reflect.has(routes, 'close');\n").length, 1);
  assert.equal(
    issuesFor("Reflect.deleteProperty(routes, 'close');\n").length,
    1,
  );
});

void test('a command word added to or deleted from a set is reported', () => {
  assert.equal(issuesFor("routes.add('close');\n").length, 1);
  assert.equal(issuesFor("routes.delete('close');\n").length, 1);
});

void test('a non-word string that is the receiver of endsWith against an argument is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nif ('gyblos seller'.endsWith(command)) run();\n";
  assert.equal(issuesFor(source).length, 1);
});

void test('a literal compared with the positionals root is reported even when it is not a command word', () => {
  assert.equal(
    issuesFor(
      "const first = positionals[0];\nif (first === 'migrate') run();\n",
    ).length,
    1,
  );
});

void test('a list spread from a set and matched against an argument is reported', () => {
  assert.equal(
    issuesFor(
      "const KNOWN = [...new Set(['promote'])];\nif (KNOWN.includes(args[0])) run();\n",
    ).length,
    1,
  );
});

void test('a list spread from another array literal and matched against an argument is reported', () => {
  assert.equal(
    issuesFor(
      "const KNOWN = [...['promote']];\nif (KNOWN.includes(args[0])) run();\n",
    ).length,
    1,
  );
});

void test('a list built with Array.from over a set and matched against an argument is reported', () => {
  assert.equal(
    issuesFor(
      "const KNOWN = Array.from(new Set(['promote']));\nif (KNOWN.includes(args[0])) run();\n",
    ).length,
    1,
  );
});

void test('a command word spread into an argument array passed to a call is reported', () => {
  assert.equal(issuesFor("run('gyblos', [...['seller']]);\n").length, 1);
});

void test('a command word spread straight into the arguments of a call is reported', () => {
  assert.equal(issuesFor("run(...['seller']);\n").length, 1);
});

void test('a command word in an argument array wrapped in a cast, a parenthesis, a branch or a new expression is reported', () => {
  const sources = [
    "run('gyblos', ['seller'] as const);\n",
    "run('gyblos', ['seller'] satisfies string[]);\n",
    "run('gyblos', (['seller']));\n",
    "run(...(flag ? ['seller'] : []));\n",
    "run('gyblos', flag ? ['seller'] : []);\n",
    "run('gyblos', ([] as string[]) || ['seller']);\n",
    "run('gyblos', new Array('seller'));\n",
    "new X('gyblos', ['seller']);\n",
  ];
  assert.deepEqual(
    sources.map((source) => issuesFor(source).length),
    sources.map(() => 1),
  );
});

void test('a command word listed inline through a spread and iterated with for...of is reported', () => {
  assert.equal(
    issuesFor("for (const word of [...['seller']]) run(word);\n").length,
    1,
  );
});

void test('a command word in a branch of an argument array element is reported', () => {
  const sources = [
    "run('gyblos', [flag ? 'seller' : 'start']);\n",
    "run('gyblos', [flag || 'seller']);\n",
    "for (const word of [flag ? 'seller' : 'start']) run(word);\n",
  ];
  assert.deepEqual(
    sources.map((source) => issuesFor(source).length),
    sources.map(() => 1),
  );
});

void test('a command word in an array property of an object argument is reported', () => {
  const sources = [
    "run('gyblos', { args: ['seller'] });\n",
    "run({ command: 'gyblos', args: ['seller'] });\n",
    "new Cmd({ argv: ['seller'] });\n",
  ];
  assert.deepEqual(
    sources.map((source) => issuesFor(source).length),
    sources.map(() => 1),
  );
});

void test('a command word in Array.of passed as an argument array is reported', () => {
  assert.equal(issuesFor("run('gyblos', Array.of('seller'));\n").length, 1);
});

void test('a command word in a list set into a constant is reported under the constant', () => {
  const issues = issuesFor("const KNOWN = new Set(['seller']);\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /held in 'KNOWN'/);
});

void test('a command word in an object argument reached through a branch, a spread, a nested object or an argument array is reported', () => {
  const sources = [
    "run(mainnet ? { command: 'gyblos', args: ['seller'] } : { command: 'gyblos', args: [] });\n",
    "run({ ...(mainnet ? { args: ['seller'] } : {}) });\n",
    "run({ opts: { args: ['seller'] } });\n",
    "run({ ...{ args: ['seller'] } });\n",
    "run({ args: { x: ['seller'] } as const });\n",
    "run('gyblos', [{ args: ['seller'] }]);\n",
  ];
  assert.deepEqual(
    sources.map((source) => issuesFor(source).length),
    sources.map(() => 1),
  );
});

void test('a command word held in a constant built by Array.of, Array or new Array is reported under the constant', () => {
  for (const source of [
    "const K = Array.of('seller');\n",
    "const K = Array('seller');\n",
    "const K = new Array('seller');\n",
  ]) {
    const issues = issuesFor(source);
    assert.equal(issues.length, 1, source);
    assert.match(issues[0] ?? '', /held in 'K'/, source);
  }
});
