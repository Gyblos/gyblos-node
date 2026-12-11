import { posix } from 'node:path';

import {
  BASELINE_PATH,
  DOC_PATH_SOURCES,
  repositoryScope,
  type DocsBaseline,
  type DocsIssue,
  type DocsSource,
} from './docs-repository';

const DOC_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const REACHABILITY_ROOTS = ['AGENTS.md', 'docs/README.md'];
const REPOSITORY_ROOTS = [
  '.agents/',
  '.claude/',
  '.github/',
  'apps/',
  'docs/',
  'lab/',
  'packages/',
  'scripts/',
  'tests/',
  'tooling/',
];
const PATH_EXTENSION = /\.(?:css|json|md|mjs|rs|sh|toml|ts|tsx|yaml|yml)$/;
const EXTERNAL_LINK = /^[a-z][a-z0-9+.-]*:/i;

export interface LinkScope {
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
  baseline: DocsBaseline;
}

export interface DocsLinkReport {
  issues: DocsIssue[];
  docs: number;
  links: number;
}

function trackedPath(token: string): string {
  const withoutFragment = token.split('#')[0] ?? '';
  const withoutLine = withoutFragment.replace(/:\d+(?:-\d+)?$/, '');
  return withoutLine.replace(/^\.\//, '');
}

function fileExists(
  path: string,
  files: ReadonlySet<string>,
  directories: ReadonlySet<string>,
): boolean {
  if (files.has(path)) return true;
  const directory = path.endsWith('/') ? path : `${path}/`;
  if (directories.has(directory)) return true;
  for (const file of files) if (file.startsWith(directory)) return true;
  return false;
}

export function linkIssues(
  sources: readonly DocsSource[],
  scope: LinkScope,
): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const broken = new Set<string>();
  const unresolved = new Set<string>();
  for (const source of sources) {
    const base = source.path.split('/').slice(0, -1).join('/');
    source.text.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(DOC_LINK)) {
        const target = match[1] ?? '';
        if (!target || target.startsWith('#') || target.startsWith('/'))
          continue;
        if (EXTERNAL_LINK.test(target) || target.includes('<')) continue;
        const token = trackedPath(target);
        if (!token) continue;
        const resolved = posix.normalize(
          [base, token].filter(Boolean).join('/'),
        );
        if (fileExists(resolved, scope.files, scope.directories)) continue;
        broken.add(`${source.path} ${target}`);
        if (scope.baseline.brokenLinks.includes(`${source.path} ${target}`))
          continue;
        issues.push({
          source: source.path,
          line: index + 1,
          message: `link "${target}" does not resolve to a tracked file`,
        });
      }
      if (!DOC_PATH_SOURCES.test(source.path)) return;
      for (const match of line.matchAll(/`([^`\n]+)`/g)) {
        for (const raw of (match[1] ?? '').split(/[\s,()]+/)) {
          if (!REPOSITORY_ROOTS.some((root) => raw.startsWith(root))) continue;
          const token = trackedPath(raw.replace(/[.,;:]+$/, ''));
          if (!PATH_EXTENSION.test(token)) continue;
          if (/[<>{}*]/.test(token)) continue;
          const fromFile = posix.normalize(
            [base, token].filter(Boolean).join('/'),
          );
          if (
            fileExists(token, scope.files, scope.directories) ||
            fileExists(fromFile, scope.files, scope.directories)
          )
            continue;
          unresolved.add(`${source.path} ${token}`);
          if (
            scope.baseline.unresolvedPaths.includes(`${source.path} ${token}`)
          )
            continue;
          issues.push({
            source: source.path,
            line: index + 1,
            message: `path "${token}" does not resolve to a tracked file`,
          });
        }
      }
    });
  }
  for (const entry of scope.baseline.brokenLinks)
    if (!broken.has(entry))
      issues.push({
        source: BASELINE_PATH,
        line: 1,
        message: `baseline link "${entry}" no longer breaks; remove it`,
      });
  for (const entry of scope.baseline.unresolvedPaths)
    if (!unresolved.has(entry))
      issues.push({
        source: BASELINE_PATH,
        line: 1,
        message: `baseline path "${entry}" now resolves; remove it`,
      });
  return issues;
}

export function reachableDocuments(
  sources: readonly DocsSource[],
  roots: readonly string[],
): Set<string> {
  const text = new Map(sources.map((source) => [source.path, source.text]));
  const reached = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || reached.has(current)) continue;
    reached.add(current);
    const body = text.get(current);
    if (body === undefined) continue;
    const base = current.split('/').slice(0, -1).join('/');
    for (const match of body.matchAll(DOC_LINK)) {
      const target = match[1] ?? '';
      if (!target || target.startsWith('#') || target.startsWith('/')) continue;
      if (EXTERNAL_LINK.test(target)) continue;
      const resolved = posix.normalize(
        [base, trackedPath(target)].filter(Boolean).join('/'),
      );
      if (text.has(resolved) && !reached.has(resolved)) pending.push(resolved);
    }
  }
  return reached;
}

export function reachabilityIssues(
  sources: readonly DocsSource[],
): DocsIssue[] {
  const reached = reachableDocuments(sources, REACHABILITY_ROOTS);
  return sources
    .filter(
      (source) =>
        /^docs\/.+\.md$/.test(source.path) && !reached.has(source.path),
    )
    .map((source) => ({
      source: source.path,
      line: 1,
      message: 'document is not reachable from docs/README.md or AGENTS.md',
    }));
}

export async function checkDocsLinks(root: string): Promise<DocsLinkReport> {
  const scope = await repositoryScope(root);
  const issues = [
    ...linkIssues(scope.linked, {
      files: scope.files,
      directories: scope.directories,
      baseline: scope.baseline,
    }),
    ...reachabilityIssues(scope.linked),
  ];
  return {
    issues,
    docs: scope.docs.length,
    links: scope.linked.reduce(
      (total, source) => total + [...source.text.matchAll(DOC_LINK)].length,
      0,
    ),
  };
}
