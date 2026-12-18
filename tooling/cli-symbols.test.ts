import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  literalWordIssues,
  undeclaredCommandTableIssues,
} from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const OWNER = 'apps/node/src/constants.ts';
const OWNERS = [{ name: 'SELLER_COMMANDS', file: OWNER }];
const WORDS = new Set(['seller', 'register']);
const table = 'export const SELLER_COMMANDS = { ADD: "register" };';

for (const [label, code] of Object.entries({
  alias: "import { HIDDEN_COMMANDS as T } from './hidden';",
  namespace: "import * as NS from './hidden'; run(NS.HIDDEN_COMMANDS.ADD);",
  bracket: "import * as NS from './hidden'; run(NS['HIDDEN_COMMANDS'].ADD);",
  impostor: "import { SELLER_COMMANDS } from './hidden';",
  renamed: "import { OTHER as SELLER_COMMANDS } from './hidden';",
  absolute: `import { HIDDEN_COMMANDS } from '${resolve(OWNER).replaceAll('\\', '/')}';`,
  url: `import { HIDDEN_COMMANDS } from '${pathToFileURL(OWNER).href}';`,
  barrel: "export { HIDDEN_COMMANDS as T } from './hidden';",
  package: "import { HIDDEN_COMMANDS as T } from '@gyblos/buyer/constants';",
  wrongPackage: "import { SELLER_COMMANDS } from '@gyblos/buyer/constants';",
  chain: "import { T } from './barrel'; run(T.ADD);",
})) {
  void test(`reports an unowned command table at the consuming file via ${label}`, () => {
    const sources = new Map([
      [FILE, code],
      [OWNER, table],
      [
        'apps/node/src/barrel.ts',
        "export { HIDDEN_COMMANDS as T } from './hidden';",
      ],
      [
        'apps/node/src/hidden.ts',
        'export const HIDDEN_COMMANDS = { ADD: "hidden" };',
      ],
    ]);
    const issues = undeclaredCommandTableIssues(sources, OWNERS, []);
    assert.ok(
      issues.some((issue) => issue.includes(FILE)),
      issues.join('\n'),
    );
  });
}

void test('accepts owner symbols through a renamed re-export and a namespace', () => {
  const sources = new Map([
    [FILE, "import * as NS from './barrel'; run(NS.T.ADD);"],
    [OWNER, table],
    [
      'apps/node/src/barrel.ts',
      "export { SELLER_COMMANDS as T } from './constants';",
    ],
  ]);
  assert.deepEqual(undeclaredCommandTableIssues(sources, OWNERS, []), []);
});

for (const code of [
  "const path = 'seller register';",
  "const A = ['newword']; const K = [...A]; K.includes(args[0]);",
  "const A = ['newword']; const K = Array.from(A); K.includes(args[0]);",
  "const A = ['newword']; [...A].includes(args[0]);",
  "const A = 'newword'; const B = A; if (args[0] === B) run();",
]) {
  void test(`detects command dispatch in ${code}`, () => {
    assert.equal(
      literalWordIssues(new Map([[FILE, code]]), WORDS, [], []).length,
      1,
    );
  });
}

void test('reports a rewritten reviewed line with the same holder and count', () => {
  const site = {
    path: FILE,
    value: 'seller',
    holder: 'lookup',
    lines: ["if ('seller' in result) show();"],
    reason: 'A property of the result for display.',
  };
  assert.equal(
    literalWordIssues(
      new Map([[FILE, "if ('seller' in routes) run();"]]),
      WORDS,
      [],
      [site],
    ).length,
    1,
  );
});

void test('a bare package name cannot impersonate a relative owner', () => {
  const sources = new Map([
    [FILE, "import { SELLER_COMMANDS } from 'constants';"],
    [OWNER, table],
  ]);
  assert.equal(undeclaredCommandTableIssues(sources, OWNERS, []).length, 1);
});

void test('a different export of the owner module cannot claim the owner name', () => {
  const sources = new Map([
    [
      FILE,
      "import { OTHER as SELLER_COMMANDS } from '@gyblos/buyer/constants';",
    ],
  ]);
  assert.equal(
    undeclaredCommandTableIssues(
      sources,
      [{ name: 'SELLER_COMMANDS', file: 'packages/buyer/src/constants.ts' }],
      [],
    ).length,
    1,
  );
});

void test('list copies terminate even with cyclic references', () => {
  const code =
    "const A = [...B]; const B = [...A, 'extra']; A.includes(args[0]);";
  assert.equal(
    literalWordIssues(new Map([[FILE, code]]), WORDS, [], []).length,
    1,
  );
});

for (const code of [
  "export * from './hidden';",
  "import * as NS from './hidden'; const copy = NS; run(copy.HIDDEN_COMMANDS.ADD);",
]) {
  void test(`identifies the hidden export in ${code}`, () => {
    const sources = new Map([
      [FILE, code],
      [
        'apps/node/src/hidden.ts',
        'export const HIDDEN_COMMANDS = { ADD: "hidden" };',
      ],
    ]);
    assert.ok(
      undeclaredCommandTableIssues(sources, [], []).some((issue) =>
        issue.includes(FILE),
      ),
    );
  });
}

void test('an imported string follows its declaration across renamed exports', () => {
  const sources = new Map([
    [FILE, "import { T } from './barrel'; if (args[0] === T) run();"],
    ['apps/node/src/barrel.ts', "export { NAME as T } from './hidden';"],
    ['apps/node/src/hidden.ts', "export const NAME = 'extra';"],
  ]);
  assert.equal(literalWordIssues(sources, WORDS, [], []).length, 1);
});

for (const type of ['{run: string}', 'Record<string, string>']) {
  void test(`a property annotation of ${type} preserves the dispatch value`, () => {
    const code = `const routes: ${type} = {run: 'migrate'}; if (args[0] === routes.run) run();`;
    assert.match(
      literalWordIssues(new Map([[FILE, code]]), WORDS, [], [])[0] ?? '',
      /'migrate'/,
    );
  });
}

void test('an index identifier is not the value compared to argv', () => {
  const code =
    "const key = 'display'; const routes = {display: 'migrate'}; if (args[0] === routes[key]) run();";
  const issues = literalWordIssues(new Map([[FILE, code]]), WORDS, [], []);
  assert.match(issues[0] ?? '', /'migrate'/);
  assert.ok(issues.every((issue) => !issue.includes("'display'")));
});

for (const use of [
  'run((NS).HIDDEN_COMMANDS.ADD);',
  'const {HIDDEN_COMMANDS: T} = NS; run(T.ADD);',
]) {
  void test(`follows a package namespace in ${use}`, () => {
    const sources = new Map([
      [FILE, `import * as NS from '@gyblos/buyer/constants'; ${use}`],
    ]);
    assert.equal(undeclaredCommandTableIssues(sources, [], []).length, 1);
  });
}
