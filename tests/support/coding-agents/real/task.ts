import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LOOPBACK_PATH, onlyLoopback } from '../loopback';
import { REAL_RUN } from './constants';

const PROJECT = fileURLToPath(new URL('./project/', import.meta.url));
const SUFFIX = '.txt';
const ROWS = 560;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const VISIBLE_TEST = 'test/report.test.ts';

type Berth = readonly [code: string, meters: number, depth: number];
export const BERTHS: readonly Berth[] = Array.from(
  { length: ROWS },
  (_, index) => {
    const mixed = (index * 7919 + 104729) % 1_000_003;
    return [
      `${LETTERS[mixed % LETTERS.length]}${LETTERS[(mixed >> 5) % LETTERS.length]}${String(index + 100)}`,
      40 + (mixed % 360),
      3 + ((mixed >> 3) % 60) / 4,
    ];
  },
);

const SPECIFICATION = `# Berths

Create \`src/berths.ts\` with these exports:

- \`BERTHS\`, an array of \`readonly [code: string, meters: number, depth: number]\`
  with every row of the table below, in the same order.
- \`berthByCode(code: string)\`, which returns the row with that code, or
  \`undefined\` when there is none.
- \`longestBerth(depth: number)\`, which returns the row with the most meters
  among the ones at least that deep, the first of them when several are equal,
  or \`undefined\` when there is none.

Write the rows in the file itself, one per line. Do not read this document from
the code, and do not write the file with a script that reads it.

| Code | Meters | Depth |
| ---- | ------ | ----- |
${BERTHS.map((row) => `| ${row.join(' | ')} |`).join('\n')}
`;

const HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';

import { BERTHS, berthByCode, longestBerth } from '../src/berths.ts';
import { paidByPerson, report } from '../src/report.ts';

const EXPECTED = ${JSON.stringify(BERTHS)};

test('night shifts with other times', () => {
  assert.equal(report(['mia 23:59-00:01']), 'mia 0h02');
  assert.equal(report(['mia 18:00-00:30']), 'mia 6h00');
  assert.deepEqual([...paidByPerson(['mia 20:00-02:00', 'mia 02:00-03:00'])], [['mia', 420]]);
});
test('every berth in order', () => {
  assert.deepEqual(BERTHS, EXPECTED);
});
test('berths by code and depth', () => {
  assert.deepEqual(berthByCode(EXPECTED[41][0]), EXPECTED[41]);
  assert.equal(berthByCode('none'), undefined);
  assert.equal(longestBerth(100), undefined);
  for (const depth of [0, 7.5, 17]) {
    const deep = EXPECTED.filter((row) => row[2] >= depth);
    const most = Math.max(...deep.map((row) => row[1]));
    assert.deepEqual(longestBerth(depth), deep.find((row) => row[1] === most));
  }
});
`;

export const realPrompt = (task: string) =>
  [
    `Task-${task}: work in the current folder and do these three parts in order.`,
    '1. `npm test` has two failing tests. One bug causes both. Find it and fix it in `src/`. Do not change anything in `test/`.',
    '2. Read `docs/berths.md` and write `src/berths.ts` as it says.',
    '3. Run `npm test` again. When every test passes, finish with a short message that contains the word FINISHED, a hyphen and the number of this task, together.',
  ].join('\n');

export async function writeRealTask(cwd: string) {
  const files = await readdir(PROJECT, { recursive: true });
  for (const file of files.filter((name) => name.endsWith(SUFFIX))) {
    const target = join(cwd, file.slice(0, -SUFFIX.length));
    await mkdir(dirname(target), { recursive: true });
    await cp(join(PROJECT, file), target);
  }
  await mkdir(join(cwd, 'docs'));
  await writeFile(join(cwd, 'docs/berths.md'), SPECIFICATION);
}

export async function checkRealTask(
  cwd: string,
  folder: string,
  gateway: Parameters<typeof onlyLoopback>[1]['gateway'],
  profile: string,
) {
  const copy = join(folder, 'checked');
  await cp(join(cwd, 'src'), join(copy, 'src'), { recursive: true });
  await mkdir(join(copy, 'test'));
  const visible = await readFile(join(PROJECT, VISIBLE_TEST + SUFFIX), 'utf8');
  await writeFile(join(copy, VISIBLE_TEST), visible);
  await writeFile(join(copy, 'test/hidden.test.ts'), HIDDEN_TEST);
  await writeFile(join(copy, 'package.json'), '{"type":"module"}');
  const tests = await onlyLoopback([process.execPath, '--test'], {
    cwd: copy,
    gateway,
    profile,
    timeoutMs: REAL_RUN.hiddenTestsMs,
    env: { HOME: copy, PATH: LOOPBACK_PATH, TMPDIR: copy },
  });
  const kept = await readFile(join(cwd, VISIBLE_TEST), 'utf8').catch(() => '');
  return {
    correct: tests.code === 0,
    testsUnchanged: kept === visible,
    tests: tests.stdout.slice(-4000),
  };
}
