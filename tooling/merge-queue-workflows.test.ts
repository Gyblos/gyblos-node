import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { parse } from 'yaml';

import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');
const REQUIRED_WORKFLOWS = ['ci.yml', 'security.yml', 'semgrep.yml'];
const TRIGGERS: Record<string, string[]> = {
  'ci.yml': ['merge_group', 'pull_request', 'push', 'schedule'],
  'security.yml': ['merge_group', 'pull_request', 'push'],
  'semgrep.yml': ['merge_group', 'pull_request', 'push'],
};
const BRANCHES = ['develop', 'main'];
const PULL_REQUEST_BASE = 'github.event.pull_request.base.sha';
const MERGE_GROUP_BASE = 'github.event.merge_group.base_sha';
const WRITE_LEVELS = ['write', 'write-all'];

function workflow(name: string): string {
  return readFileSync(join(ROOT, '.github/workflows', name), 'utf8');
}

function parseWorkflow(text: string): Record<string, unknown> {
  const document: unknown = parse(text);
  assert.ok(isRecord(document), 'the workflow is not a mapping');
  return document;
}

function entriesDeep(value: unknown): [string | undefined, unknown][] {
  const out: [string | undefined, unknown][] = [];
  const walk = (key: string | undefined, item: unknown): void => {
    out.push([key, item]);
    if (Array.isArray(item)) {
      for (const child of item) walk(undefined, child);
    } else if (isRecord(item)) {
      for (const [childKey, child] of Object.entries(item)) {
        walk(childKey, child);
      }
    }
  };
  walk(undefined, value);
  return out;
}

function stringValues(text: string): string[] {
  return entriesDeep(parseWorkflow(text))
    .map(([, item]) => item)
    .filter((item): item is string => typeof item === 'string');
}

function expressionBodies(value: string): string[] {
  const bodies: string[] = [];
  let start = value.indexOf('${{');
  while (start !== -1) {
    let quoted = false;
    let end = start + 3;
    while (end < value.length && (quoted || !value.startsWith('}}', end))) {
      if (value[end] === "'") quoted = !quoted;
      end += 1;
    }
    bodies.push(value.slice(start + 3, end).toLowerCase());
    start = value.indexOf('${{', end + 2);
  }
  return bodies;
}

function expressions(text: string): string[] {
  return stringValues(text).flatMap(expressionBodies);
}

function jobRecords(text: string): Record<string, unknown>[] {
  const jobs = parseWorkflow(text).jobs;
  return isRecord(jobs) ? Object.values(jobs).filter(isRecord) : [];
}

function triggerConfig(text: string): Record<string, unknown> {
  const on = parseWorkflow(text).on;
  assert.ok(isRecord(on), 'the workflow has no on: mapping');
  return on;
}

function triggerKeys(text: string): string[] {
  return Object.keys(triggerConfig(text)).sort();
}

function branches(text: string, event: string): unknown {
  const config = triggerConfig(text)[event];
  return isRecord(config) ? config.branches : undefined;
}

function keyIs(key: string | undefined, name: string): boolean {
  return key !== undefined && key.toLowerCase() === name;
}

function valueIs(item: unknown, word: string): boolean {
  return typeof item === 'string' && item.toLowerCase() === word;
}

function readsSecret(text: string): boolean {
  return entriesDeep(parseWorkflow(text)).some(
    ([key, item]) =>
      (keyIs(key, 'secrets') && valueIs(item, 'inherit')) ||
      (typeof item === 'string' &&
        expressionBodies(item).some((body) => /\bsecrets\b/.test(body))),
  );
}

function isWriteLevel(item: unknown): boolean {
  return typeof item === 'string' && WRITE_LEVELS.includes(item.toLowerCase());
}

function grantsWrite(text: string): boolean {
  return entriesDeep(parseWorkflow(text)).some(
    ([key, item]) =>
      keyIs(key, 'permissions') &&
      (isWriteLevel(item) ||
        (isRecord(item) && Object.values(item).some(isWriteLevel))),
  );
}

function runsPullRequestTarget(text: string): boolean {
  return entriesDeep(parseWorkflow(text)).some(
    ([key, item]) =>
      keyIs(key, 'pull_request_target') || valueIs(item, 'pull_request_target'),
  );
}

function checkoutSteps(text: string): Record<string, unknown>[] {
  return jobRecords(text)
    .flatMap((job) => {
      const steps: unknown = job.steps;
      return Array.isArray(steps) ? steps.filter(isRecord) : [];
    })
    .filter(
      (step) =>
        typeof step.uses === 'string' &&
        step.uses.toLowerCase().startsWith('actions/checkout@'),
    );
}

function checkoutCount(text: string): number {
  return checkoutSteps(text).length;
}

function credentialsDisabledCount(text: string): number {
  return checkoutSteps(text).filter(
    (step) => isRecord(step.with) && step.with['persist-credentials'] === false,
  ).length;
}

function scanJob(...steps: string[]): string {
  return ['jobs:', '  scan:', '    steps:', ...steps].join('\n');
}

void test('merge queue: every workflow that produces a required check runs on merge_group', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    assert.ok(
      triggerKeys(workflow(name)).includes('merge_group'),
      `${name} must run on merge_group`,
    );
  }
});

void test('merge queue: the required workflows accept only their expected trigger events', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    assert.deepEqual(
      triggerKeys(workflow(name)),
      TRIGGERS[name],
      `${name} trigger events`,
    );
  }
});

void test('merge queue: the push and pull_request triggers of the required workflows keep their branches', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const text = workflow(name);
    assert.deepEqual(
      branches(text, 'pull_request'),
      BRANCHES,
      `${name} pull_request`,
    );
    assert.deepEqual(branches(text, 'push'), BRANCHES, `${name} push`);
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

void test('merge queue: the required workflows set read-only top-level permissions and none per job', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const document = parseWorkflow(workflow(name));
    assert.deepEqual(
      document.permissions,
      { contents: 'read' },
      `${name} top-level permissions`,
    );
    for (const job of jobRecords(workflow(name))) {
      assert.equal(job.permissions, undefined, `${name} sets job permissions`);
    }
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
    assert.equal(
      stringValues(workflow(name)).some((value) =>
        /github\.event\.pull_request\.(body|labels)/i.test(value),
      ),
      false,
      `${name} must not depend on the PR body: merge_group has none`,
    );
  }
});

void test('merge queue: pr-body stays pull_request-only and is not a required check', () => {
  assert.equal(
    triggerKeys(workflow('pr-body.yml')).includes('merge_group'),
    false,
  );
});

void test('merge queue guard: flags a checkout whose persist-credentials line is hidden in a comment', () => {
  const fixture = scanJob(
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    '        with:',
    '          # persist-credentials: false',
    '          fetch-depth: 0',
  );
  assert.notEqual(
    checkoutCount(fixture),
    credentialsDisabledCount(fixture),
    'a commented-out persist-credentials line must not count',
  );
});

void test("merge queue guard: flags a secret read by index, such as secrets['TOKEN']", () => {
  const fixture = scanJob('      - run: echo "${{ secrets[\'TOKEN\'] }}"');
  assert.equal(readsSecret(fixture), true);
});

void test('merge queue guard: flags a secret read through toJSON(secrets)', () => {
  const fixture = scanJob('      - run: echo "${{ toJSON(secrets) }}"');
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

void test('merge queue guard: flags a secret inside a block scalar line that starts with #', () => {
  const fixture = scanJob(
    '      - run: |',
    '          # ${{ secrets.TOKEN }}',
    '          echo done',
  );
  assert.equal(readsSecret(fixture), true);
});

void test('merge queue guard: flags a quoted checkout whose credentials are not disabled', () => {
  const fixture = scanJob(
    "      - uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'",
  );
  assert.equal(checkoutCount(fixture) - credentialsDisabledCount(fixture), 1);
});

void test('merge queue guard: flags secrets inherited under a quoted key', () => {
  const fixture = [
    'jobs:',
    '  call:',
    '    uses: ./.github/workflows/reusable.yml',
    '    "secrets": inherit',
  ].join('\n');
  assert.equal(readsSecret(fixture), true);
});

void test("merge queue guard: flags a secret read after a quoted '}' inside an expression", () => {
  const fixture = scanJob(
    "      - run: echo \"${{ '}' && '' || secrets.TOKEN }}\"",
  );
  assert.equal(readsSecret(fixture), true);
});

void test("merge queue guard: flags a pull request base read after a quoted '}}' inside an expression", () => {
  const fixture = scanJob(
    "      - run: echo \"${{ '}}' && '' || github.event.pull_request.base.sha }}\"",
  );
  const unguarded = expressions(fixture).filter(
    (expression) =>
      expression.includes(PULL_REQUEST_BASE) &&
      !expression.includes(MERGE_GROUP_BASE),
  );
  assert.equal(unguarded.length, 1, 'the unguarded pull request base read');
});

void test('merge queue guard: passes a quoted brace that stays inside a clean expression', () => {
  const fixture = scanJob(
    '      - run: echo "${{ \'}\' && github.event.merge_group.base_sha }}"',
  );
  assert.equal(readsSecret(fixture), false);
  assert.equal(
    expressions(fixture).some((expression) =>
      expression.includes(PULL_REQUEST_BASE),
    ),
    false,
  );
});

void test('merge queue guard: flags an upper-case secrets context', () => {
  const fixture = scanJob('      - run: echo "${{ SECRETS.TOKEN }}"');
  assert.equal(readsSecret(fixture), true);
});

void test('merge queue guard: flags an upper-case checkout whose credentials are not disabled', () => {
  const fixture = scanJob(
    '      - uses: Actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  );
  assert.equal(checkoutCount(fixture) - credentialsDisabledCount(fixture), 1);
});

void test('merge queue guard: flags an upper-case permissions key that grants write', () => {
  assert.equal(grantsWrite('Permissions: write-all'), true);
});
