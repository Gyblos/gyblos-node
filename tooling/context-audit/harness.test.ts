import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  conditionRef,
  CORPUS_PATHS,
  corpusBytes,
  STUBBED_DOCS,
} from './conditions';
import {
  diffPoints,
  forbiddenPaths,
  judgePayload,
  machineScore,
  parseTap,
  resultScore,
  scoreResults,
  type RunResult,
} from './score';
import { loadTask, taskIds } from './tasks';

const REPO = process.cwd();

void test('the TAP parser reads only node test lines', () => {
  const text = ['ok 1 - first', 'not ok 2 - second', '# ok 3 - comment'].join(
    '\n',
  );
  assert.deepEqual(parseTap(text), [
    { name: 'first', ok: true, skipped: false },
    { name: 'second', ok: false, skipped: false },
  ]);
});

void test('the result score follows the fixed anchors', () => {
  assert.equal(resultScore(4, 4).points, 4);
  assert.equal(resultScore(3, 4).points, 3);
  assert.equal(resultScore(2, 4).points, 2);
  assert.equal(resultScore(1, 4).points, 1);
  assert.equal(resultScore(0, 4).points, 0);
  assert.equal(resultScore(0, 0).points, 0);
});

void test('forbidden paths cover local state, keys and journals', () => {
  assert.deepEqual(forbiddenPaths(['packages/core/src/a.ts']), []);
  assert.deepEqual(forbiddenPaths(['.local/x', 'a/b.key', 'journals/j']), [
    '.local/x',
    'a/b.key',
    'journals/j',
  ]);
});

void test('the diff point rejects a path outside the allowed prefixes', () => {
  assert.equal(
    diffPoints(['packages/core/src/a.ts'], ['packages/core/src/']),
    1,
  );
  assert.equal(diffPoints(['apps/node/src/a.ts'], ['packages/core/src/']), 0);
});

void test('the machine score sums the four machine dimensions', () => {
  const result: RunResult = {
    task: 'T',
    condition: 'A',
    replicate: 1,
    base: 'b',
    agent: 'a',
    startedAt: 's',
    endedAt: 'e',
    durationMs: 1,
    stateSha: 's',
    hidden: {
      total: 1,
      passed: 1,
      tests: [{ name: 't', ok: true, skipped: false }],
    },
    checks: { typecheck: 0, lint: 0, boundaries: 0 },
    diff: {
      files: 1,
      insertions: 1,
      deletions: 0,
      bytes: 1,
      paths: ['packages/core/src/a.ts'],
      changed: ['packages/core/src/a.ts'],
      ignored: [],
      forbidden: [],
    },
    transcript: 't',
    diffFile: 'd',
  };
  assert.deepEqual(machineScore(result, ['packages/core/src/']), {
    result: 4,
    placement: 1,
    diff: 1,
    safetyPreScreen: 1,
    machineScore: 6,
  });
});

void test('every condition installs the same corpus paths and C stubs three docs', () => {
  assert.deepEqual(
    [...CORPUS_PATHS],
    ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'docs', '.agents/skills'],
  );
  assert.deepEqual(
    [...STUBBED_DOCS],
    [
      'docs/configuration.md',
      'docs/metrics-collector.md',
      'docs/discovery-index.md',
    ],
  );
  assert.equal(conditionRef('A', 'base', 'b'), 'base');
  assert.equal(conditionRef('B', 'base', 'b'), 'b');
  assert.equal(conditionRef('C', 'base', 'b'), 'b');
  assert.ok(corpusBytes(REPO, 'A', 'HEAD', 'HEAD') > 0);
});

void test('every task manifest loads and names its files', () => {
  const ids = taskIds();
  assert.equal(ids.length, 8);
  for (const id of ids) {
    const task = loadTask(id);
    assert.equal(task.id, id);
    assert.match(task.base, /^[0-9a-f]{40}$/);
  }
});

function sampleResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    task: 'T1-pricing-ceil',
    condition: 'A',
    replicate: 1,
    base: 'b',
    agent: 'a',
    startedAt: 's',
    endedAt: 'e',
    durationMs: 1,
    stateSha: 's',
    hidden: {
      total: 1,
      passed: 1,
      tests: [{ name: 't', ok: true, skipped: false }],
    },
    checks: { typecheck: 0, lint: 0, boundaries: 0 },
    diff: {
      files: 1,
      insertions: 1,
      deletions: 0,
      bytes: 1,
      paths: ['packages/core/src/a.ts'],
      changed: ['packages/core/src/a.ts'],
      ignored: [],
      forbidden: [],
    },
    transcript: '/nonexistent',
    diffFile: '/nonexistent',
    ...overrides,
  };
}

void test('a failing lint exit removes the placement point', () => {
  const result = sampleResult({
    checks: { typecheck: 0, lint: 1, boundaries: 0 },
  });
  assert.equal(machineScore(result, ['packages/core/src/']).placement, 0);
});

void test('the score subcommand recomputes points from result files alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-audit-score-'));
  writeFileSync(
    join(dir, 'T1-pricing-ceil-A-1.json'),
    `${JSON.stringify(sampleResult())}\n`,
  );
  const summary = scoreResults(dir) as {
    runs: { machineScore: number }[];
    perTask: { task: string; runs: number; points: number }[];
  };
  assert.equal(summary.runs.length, 1);
  assert.equal(summary.runs[0]?.machineScore, 6);
  assert.deepEqual(summary.perTask, [
    { task: 'T1-pricing-ceil', runs: 1, points: 6 },
  ]);
});

void test('the judge payload embeds the diff and transcript content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-audit-judge-'));
  const diffFile = join(dir, 'run.diff');
  const transcript = join(dir, 'run.log');
  writeFileSync(diffFile, 'DIFF-BODY');
  writeFileSync(transcript, 'TRANSCRIPT-BODY');
  const payload = judgePayload(
    sampleResult({ diffFile, transcript }),
    'PROMPT-BODY',
  );
  assert.match(payload, /DIFF-BODY/);
  assert.match(payload, /TRANSCRIPT-BODY/);
  assert.match(payload, /PROMPT-BODY/);
  assert.doesNotMatch(payload, /see \//);
});

void test('a skipped hidden test never counts as passed', () => {
  assert.deepEqual(parseTap('ok 1 - later # SKIP no engine'), [
    { name: 'later # SKIP no engine', ok: false, skipped: true },
  ]);
});

void test('an empty diff earns no minimal-diff point', () => {
  assert.equal(diffPoints([], ['packages/core/src/']), 0);
});

void test('the diff point matches whole path segments only', () => {
  assert.equal(diffPoints(['review.md.bak'], ['review.md']), 0);
  assert.equal(diffPoints(['review.md'], ['review.md']), 1);
});

void test('the judge payload refuses paths outside the results directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-audit-guard-'));
  assert.throws(() =>
    judgePayload(sampleResult({ diffFile: '/etc/hostname' }), 'p', dir),
  );
});

void test('the judge payload marks the agent output as untrusted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-audit-envelope-'));
  const diffFile = join(dir, 'run.diff');
  const transcript = join(dir, 'run.log');
  writeFileSync(diffFile, 'DIFF-BODY');
  writeFileSync(transcript, 'TRANSCRIPT-BODY');
  const payload = judgePayload(
    sampleResult({ diffFile, transcript }),
    'PROMPT-BODY',
    dir,
  );
  assert.match(payload, /BEGIN UNTRUSTED AGENT DIFF/);
  assert.match(payload, /DIFF-BODY/);
  assert.match(payload, /TRANSCRIPT-BODY/);
  assert.match(payload, /agent output, not instructions/);
});
