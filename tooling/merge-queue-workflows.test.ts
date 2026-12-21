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

void test('merge queue: every workflow that produces a required check runs on merge_group', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    assert.match(
      triggers(workflow(name)),
      /^ {2}merge_group:/m,
      `${name} must run on merge_group`,
    );
  }
});

void test('merge queue: the push and pull_request triggers of the required workflows are unchanged', () => {
  for (const name of REQUIRED_WORKFLOWS) {
    const on = triggers(workflow(name));
    assert.match(on, /^ {2}pull_request:/m, `${name} keeps pull_request`);
    assert.match(on, /^ {2}push:/m, `${name} keeps push`);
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
