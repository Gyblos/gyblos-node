// Run one Linux CI shard using the same test globs and Node options as the full suite.
import { globSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { run } from 'node:test';

import { spec } from 'node:test/reporters';

import history from './ci-shard-durations.json' with { type: 'json' };
import { assignShards } from './ci-shards';
import { testConcurrency } from './test-suites';

const args = process.argv.slice(2);
const listOnly = args[0] === '--files';
const [selection = '', ...patterns] = listOnly ? args.slice(1) : args;
const [index, count] = selection.split('/').map(Number);
if (
  !index ||
  !count ||
  !/^\d+\/\d+$/.test(selection) ||
  index > count ||
  !patterns.length
) {
  throw new Error('Expected shard index/count and test file patterns');
}
const chosen = process.env.TEST_FILES ?? 'all';
const wanted = new Set(chosen.split(' '));
const files = globSync(patterns, {
  exclude: (name) => name === 'node_modules',
})
  .filter((path) => statSync(path).isFile())
  .filter((path) => chosen === 'all' || wanted.has(path));
if (!files.length) throw new Error('No test files matched the suite');
const selected = assignShards(files, new Map(Object.entries(history)), count)[
  index - 1
];
if (!selected) throw new Error('Invalid shard');
if (listOnly) {
  console.log(selected.join(' '));
} else if (selected.length) {
  const results = run({
    files: selected,
    concurrency: testConcurrency(availableParallelism()),
  });
  results.on('test:summary', ({ success, file, counts }) => {
    if (!success) process.exitCode = 1;
    if (
      file &&
      /(?:^|\/)tests\/lab\/(?:cli-e2e-|desktop-journey)[^/]*\.test\.ts$/.test(
        file.replaceAll('\\', '/'),
      )
    ) {
      console.log(file, JSON.stringify(counts));
      if (counts.skipped || counts.todo) process.exitCode = 1;
    }
  });
  results.compose(spec).pipe(process.stdout);
}
