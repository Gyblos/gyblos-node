import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const STATIC_JOBS = ['static', 'static-tools'];
const OUTSIDE_LINT = ['typecheck', 'workers:check', 'docs:build', 'docs:test'];

const jobNames = [
  ...WORKFLOW.slice(WORKFLOW.indexOf('\njobs:\n')).matchAll(
    /\n {2}([a-z][a-z0-9-]*):\n/g,
  ),
].map((match) => match[1] ?? '');

function jobBlock(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `ci.yml has no ${name} job`);
  const rest = WORKFLOW.slice(start + 1);
  const end = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

function commandPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`pnpm (exec )?${escaped}(\\s|$)`);
}

function checkNeeds(): string[] {
  const block = jobBlock('check');
  const start = block.indexOf('\n    needs:');
  assert.notEqual(start, -1, 'the check job lists no needs');
  const section = block.slice(start);
  const stop = section.indexOf('\n    runs-on:');
  return section
    .slice(0, stop === -1 ? undefined : stop)
    .replace(/^\s*needs:/, '')
    .replace(/[[\],]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

void test('ci workflow: check aggregates every job the workflow defines', () => {
  assert.deepEqual(
    checkNeeds().sort(),
    jobNames.filter((name) => name !== 'check').sort(),
  );
});

void test('ci workflow: the static jobs run every lint member and nothing twice', () => {
  const root: unknown = JSON.parse(
    readFileSync(join(ROOT, 'package.json'), 'utf8'),
  );
  assert.ok(isRecord(root) && isRecord(root.scripts));
  const { lint } = root.scripts;
  assert.ok(typeof lint === 'string', 'package.json has no lint script');
  const members = lint
    .split(' && ')
    .map((command: string) =>
      command.startsWith('pnpm ') ? command.slice(5) : command,
    )
    .map((command: string) => command.split(' ')[0] ?? '');
  assert.ok(members.length > 0);
  const blocks = STATIC_JOBS.map(jobBlock);
  for (const member of [...members, ...OUTSIDE_LINT]) {
    const pattern = commandPattern(member);
    assert.equal(
      blocks.filter((block) => pattern.test(block)).length,
      1,
      `${member} must run in exactly one static job`,
    );
  }
  assert.equal(
    blocks.filter((block) =>
      block.includes('node --import tsx --test "tests/docs-*.test.ts"'),
    ).length,
    1,
    'the docs tests must run in exactly one static job',
  );
  for (const block of blocks)
    assert.doesNotMatch(
      block,
      commandPattern('lint'),
      'a static job runs all of pnpm lint',
    );
});

void test('ci workflow: the static jobs run in every tier and keep the docs-only subset', () => {
  for (const name of STATIC_JOBS) {
    const block = jobBlock(name);
    assert.doesNotMatch(
      block,
      /post-merge|tier !=/,
      `${name} must run in every tier`,
    );
    assert.match(
      block,
      /needs\.changes\.outputs\.code != 'true'/,
      `${name} must run its docs-only subset`,
    );
  }
});
