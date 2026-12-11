import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  checkDocsLinks,
  linkIssues,
  reachabilityIssues,
} from '../tooling/docs-links';
import type { DocsSource } from '../tooling/docs-repository';

const ROOT = join(import.meta.dirname, '..');
const FILES = new Set([
  'AGENTS.md',
  'docs/README.md',
  'docs/guide.md',
  'docs/deep/entry.md',
  '.agents/skills/example/SKILL.md',
]);
const DIRECTORIES = new Set(['docs/', 'docs/deep/']);
const EMPTY_BASELINE = {
  stackPins: {},
  brokenLinks: [],
  unresolvedPaths: [],
};
const scope = (brokenLinks: string[] = [], unresolvedPaths: string[] = []) => ({
  files: FILES,
  directories: DIRECTORIES,
  baseline: { ...EMPTY_BASELINE, brokenLinks, unresolvedPaths },
});

void test('docs links: a relative link that misses a tracked file names its line', () => {
  const sources: DocsSource[] = [
    { path: 'docs/guide.md', text: '# Guide\n\nSee [deep](deep/entry.md).\n' },
  ];
  assert.deepEqual(linkIssues(sources, scope()), []);
  const planted: DocsSource[] = [
    {
      path: 'docs/guide.md',
      text: '# Guide\n\nSee [gone](../missing.md).\n',
    },
  ];
  const issues = linkIssues(planted, scope());
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.line, 3);
  assert.match(issues[0]?.message ?? '', /\.\.\/missing\.md.*tracked file/);
});

void test('docs links: a quoted repository path resolves from the root or the page', () => {
  const sources: DocsSource[] = [
    {
      path: 'docs/guide.md',
      text: 'Owned by `docs/deep/entry.md` and `docs/README.md`.\n',
    },
  ];
  assert.deepEqual(linkIssues(sources, scope()), []);
  const planted: DocsSource[] = [
    { path: 'docs/guide.md', text: 'Owned by `docs/deep/absent.md`.\n' },
  ];
  const issues = linkIssues(planted, scope());
  assert.equal(issues.length, 1);
  assert.match(
    issues[0]?.message ?? '',
    /docs\/deep\/absent\.md.*tracked file/,
  );
});

void test('docs links: code fences and inline code are examples, not links', () => {
  const sources: DocsSource[] = [
    {
      path: 'docs/guide.md',
      text: '```md\n[gone](../missing.md)\n```\n\nInline `[x](../missing.md)` stays code.\n',
    },
  ];
  assert.deepEqual(linkIssues(sources, scope()), []);
  const planted: DocsSource[] = [
    { path: 'docs/guide.md', text: 'Real [gone](../missing.md) link.\n' },
  ];
  const issues = linkIssues(planted, scope());
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.line, 1);
});

void test('docs links: reference-style links resolve and carry reachability', () => {
  const sources: DocsSource[] = [
    { path: 'docs/README.md', text: 'See [guide][g].\n\n[g]: guide.md\n' },
    { path: 'docs/guide.md', text: 'body\n' },
  ];
  assert.deepEqual(linkIssues(sources, scope()), []);
  assert.deepEqual(reachabilityIssues(sources), []);
  const broken = linkIssues(
    [
      {
        path: 'docs/README.md',
        text: 'See [guide][g].\n\n[g]: missing.md\n',
      },
    ],
    scope(),
  );
  assert.equal(broken.length, 1);
  assert.match(broken[0]?.message ?? '', /missing\.md/);
  assert.equal(
    reachabilityIssues([
      { path: 'docs/README.md', text: 'nothing\n' },
      { path: 'docs/guide.md', text: 'body\n' },
    ]).length,
    1,
  );
});

void test('docs links: a baseline entry that no longer breaks must be removed', () => {
  const sources: DocsSource[] = [
    { path: 'docs/guide.md', text: 'See [gone](../missing.md).\n' },
  ];
  assert.deepEqual(
    linkIssues(sources, scope(['docs/guide.md ../missing.md'])),
    [],
  );
  const stale = linkIssues(
    [{ path: 'docs/guide.md', text: 'See [deep](deep/entry.md).\n' }],
    scope(['docs/guide.md ../missing.md']),
  );
  assert.equal(stale.length, 1);
  assert.match(stale[0]?.message ?? '', /no longer breaks.*remove it/);
});

void test('docs links: a document needs a path from docs/README.md or AGENTS.md', () => {
  const sources: DocsSource[] = [
    { path: 'AGENTS.md', text: '[Docs](docs/README.md)\n' },
    { path: 'docs/README.md', text: '[Guide](guide.md)\n' },
    { path: 'docs/guide.md', text: '[Deep](deep/entry.md)\n' },
    { path: 'docs/deep/entry.md', text: 'body\n' },
  ];
  assert.deepEqual(reachabilityIssues(sources), []);
  const orphan = reachabilityIssues([
    ...sources,
    { path: 'docs/deep/others.md', text: 'body\n' },
  ]);
  assert.equal(orphan.length, 1);
  assert.equal(orphan[0]?.source, 'docs/deep/others.md');
  assert.match(orphan[0]?.message ?? '', /reachable from docs\/README\.md/);
});

void test('docs links: every link in AGENTS.md, docs and skills resolves to a tracked file', async () => {
  const report = await checkDocsLinks(ROOT);
  assert.deepEqual(
    report.issues.map(
      (issue) => `${issue.source}:${issue.line} ${issue.message}`,
    ),
    [],
  );
  assert.ok(report.docs >= 30);
  assert.ok(report.links > 100);
});
