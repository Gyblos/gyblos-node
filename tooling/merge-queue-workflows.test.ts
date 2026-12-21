import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const ROOT = join(import.meta.dirname, '..');
const REQUIRED_WORKFLOWS = ['ci.yml', 'security.yml', 'semgrep.yml'];
const PULL_REQUEST_BASE = 'github.event.pull_request.base.sha';
const MERGE_GROUP_BASE = 'github.event.merge_group.base_sha';

function workflow(name: string): string {
  return readFileSync(join(ROOT, '.github/workflows', name), 'utf8');
}

function triggers(text: string): string {
  const start = text.indexOf('\non:\n');
  assert.notEqual(start, -1, 'the workflow has no on: block');
  const rest = text.slice(start + '\non:\n'.length);
  const end = rest.search(/^\S/m);
  return end === -1 ? rest : rest.slice(0, end);
}

function expressions(text: string): string[] {
  return [...text.matchAll(/\$\{\{(.*?)\}\}/g)].map((match) => match[1] ?? '');
}

function executable(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

function readsSecret(text: string): boolean {
  const code = executable(text);
  return (
    /\$\{\{[^}]*\bsecrets\b/.test(code) || /\bsecrets:\s*inherit\b/.test(code)
  );
}

function grantsWrite(text: string): boolean {
  return /:\s*['"]?write\b/.test(executable(text));
}

function runsPullRequestTarget(text: string): boolean {
  return /pull_request_target/.test(executable(text));
}

function checkoutCount(text: string): number {
  return executable(text).match(/uses: actions\/checkout@/g)?.length ?? 0;
}

function credentialsDisabledCount(text: string): number {
  return executable(text).match(/persist-credentials: false/g)?.length ?? 0;
}

void test('merge queue: every workflow that produces a required check runs on merge_group', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    assert.match(
      triggers(workflow(name)),
      /^ {2}merge_group:/m,
      `${name} must run on merge_group`,
    );
  }
});

void test('merge queue: the push and pull_request triggers of the required workflows keep their branches', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const on = triggers(workflow(name));
    assert.match(
      on,
      /^ {2}pull_request:\n {4}branches: \[develop, main\]$/m,
      `${name} keeps its pull_request branches`,
    );
    assert.match(
      on,
      /^ {2}push:\n {4}branches: \[develop, main\]$/m,
      `${name} keeps its push branches`,
    );
  }
});

void test('merge queue: the required workflows read no secret, run no pull_request_target and grant no write permission', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const text = workflow(name);
    assert.equal(readsSecret(text), false, `${name} reads a secret`);
    assert.equal(
      runsPullRequestTarget(text),
      false,
      `${name} runs pull_request_target`,
    );
    assert.equal(grantsWrite(text), false, `${name} grants a write permission`);
  }
});

void test('merge queue: every checkout in the required workflows drops its credentials', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const text = workflow(name);
    const checkouts = checkoutCount(text);
    const disabled = credentialsDisabledCount(text);
    assert.ok(
      checkouts > 0 && checkouts === disabled,
      `${name}: ${checkouts} checkouts, ${disabled} with persist-credentials: false`,
    );
  }
});

void test('merge queue: a required check reads the pull request base only beside its merge_group base', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    for (const expression of expressions(workflow(name))) {
      if (!expression.includes(PULL_REQUEST_BASE)) continue;
      assert.ok(
        expression.includes(MERGE_GROUP_BASE),
        `${name} reads the pull request base without the merge_group base: ${expression.trim()}`,
      );
    }
  }
});

void test('merge queue: no required check reads the pull request body or labels', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    assert.doesNotMatch(
      workflow(name),
      /github\.event\.pull_request\.(body|labels)/,
      `${name} must not depend on the PR body: merge_group has none`,
    );
  }
});

void test('merge queue: pr-body stays pull_request-only and is not a required check', () => {
  assert.doesNotMatch(triggers(workflow('pr-body.yml')), /merge_group/);
});

void test('merge queue guard: flags a checkout whose persist-credentials line is hidden in a comment', () => {
  const fixture = [
    'jobs:',
    '  scan:',
    '    steps:',
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    '        with:',
    '          # persist-credentials: false',
    '          fetch-depth: 0',
  ].join('\n');
  assert.notEqual(
    checkoutCount(fixture),
    credentialsDisabledCount(fixture),
    'a commented-out persist-credentials line must not count',
  );
});

void test("merge queue guard: flags a secret read by index, such as secrets['TOKEN']", () => {
  const fixture = [
    'jobs:',
    '  scan:',
    '    steps:',
    '      - run: echo "${{ secrets[\'TOKEN\'] }}"',
  ].join('\n');
  assert.equal(readsSecret(fixture), true);
});

void test('merge queue guard: flags a secret read through toJSON(secrets)', () => {
  const fixture = [
    'jobs:',
    '  scan:',
    '    steps:',
    '      - run: echo "${{ toJSON(secrets) }}"',
  ].join('\n');
  assert.equal(readsSecret(fixture), true);
});

void test('merge queue guard: flags secrets inherited by a called workflow', () => {
  const fixture = [
    'jobs:',
    '  call:',
    '    uses: ./.github/workflows/reusable.yml',
    '    secrets: inherit',
  ].join('\n');
  assert.equal(readsSecret(fixture), true);
});

void test("merge queue guard: flags a quoted write permission, such as contents: 'write'", () => {
  const fixture = ['permissions:', "  contents: 'write'"].join('\n');
  assert.equal(grantsWrite(fixture), true);
});

void test('merge queue guard: flags pull_request_target and write-all permissions', () => {
  const trigger = ['on:', '  pull_request_target:', '    branches: [develop]'];
  assert.equal(runsPullRequestTarget(trigger.join('\n')), true);
  assert.equal(grantsWrite('permissions: write-all'), true);
});

void test('merge queue guard: passes a clean workflow that reads only the merge group base', () => {
  const fixture = [
    'name: Clean',
    'on:',
    '  merge_group:',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  scan:',
    '    steps:',
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    '        with:',
    '          persist-credentials: false',
    '      - run: echo "${{ github.event.merge_group.base_sha }}"',
  ].join('\n');
  assert.equal(readsSecret(fixture), false);
  assert.equal(grantsWrite(fixture), false);
  assert.equal(runsPullRequestTarget(fixture), false);
  assert.equal(checkoutCount(fixture), credentialsDisabledCount(fixture));
});
