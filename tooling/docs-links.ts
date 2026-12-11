import { posix } from 'node:path';

import {
  BASELINE_PATH,
  DOC_PATH_SOURCES,
  repositoryScope,
  type DocsBaseline,
  type DocsIssue,
  type DocsSource,
} from './docs-repository';

const INLINE_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const REFERENCE_LINK = /\[([^\]]*)\]\[([^\]]*)\]/g;
const LINK_DEFINITION = /^\s{0,3}\[([^\]]+)\]:\s*(\S+)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /`[^`\n]*`/g;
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

export interface LinkTarget {
  target: string;
  line: number;
}

function proseLines(text: string): { line: string; number: number }[] {
  const lines: { line: string; number: number }[] = [];
  let fence: string | undefined;
  text.split('\n').forEach((line, index) => {
    const opening = FENCE.exec(line);
    if (opening) {
      const marker = opening[1] ?? '';
      if (fence === undefined) fence = marker;
      else if (marker.length >= fence.length && marker[0] === fence[0])
        fence = undefined;
      return;
    }
    if (fence !== undefined) return;
    lines.push({ line, number: index + 1 });
  });
  return lines;
}

export function linkTargets(text: string): LinkTarget[] {
  const definitions = new Map<string, string>();
  const lines = proseLines(text);
  for (const row of lines) {
    const definition = LINK_DEFINITION.exec(row.line);
    if (definition?.[1] && definition[2])
      definitions.set(definition[1].toLowerCase(), definition[2]);
  }
  const targets: LinkTarget[] = [];
  for (const row of lines) {
    const prose = row.line.replace(INLINE_CODE, '');
    if (LINK_DEFINITION.test(prose)) continue;
    for (const match of prose.matchAll(INLINE_LINK))
      targets.push({ target: match[1] ?? '', line: row.number });
    for (const match of prose.matchAll(REFERENCE_LINK)) {
      const label = (match[2] || match[1] || '').toLowerCase();
      const target = definitions.get(label);
      if (target !== undefined) targets.push({ target, line: row.number });
    }
  }
  return targets;
}

function trackedPath(token: string): string {
  const withoutFragment = token.split('#')[0] ?? '';
  const withoutQuery = withoutFragment.split('?')[0] ?? '';
  const withoutLine = withoutQuery.replace(/:\d+(?:-\d+)?$/, '');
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

function resolveLink(source: string, target: string): string | undefined {
  if (!target || target.startsWith('#') || target.startsWith('/'))
    return undefined;
  if (EXTERNAL_LINK.test(target) || target.includes('<')) return undefined;
  const token = trackedPath(target);
  if (!token) return undefined;
  const base = source.split('/').slice(0, -1).join('/');
  return posix.normalize([base, token].filter(Boolean).join('/'));
}

export function linkIssues(
  sources: readonly DocsSource[],
  scope: LinkScope,
): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const broken = new Set<string>();
  const unresolved = new Set<string>();
  for (const source of sources) {
    for (const link of linkTargets(source.text)) {
      const resolved = resolveLink(source.path, link.target);
      if (resolved === undefined) continue;
      if (fileExists(resolved, scope.files, scope.directories)) continue;
      broken.add(`${source.path} ${link.target}`);
      if (scope.baseline.brokenLinks.includes(`${source.path} ${link.target}`))
        continue;
      issues.push({
        source: source.path,
        line: link.line,
        message: `link "${link.target}" does not resolve to a tracked file`,
      });
    }
    if (!DOC_PATH_SOURCES.test(source.path)) continue;
    const base = source.path.split('/').slice(0, -1).join('/');
    for (const row of proseLines(source.text)) {
      for (const match of row.line.matchAll(/`([^`\n]+)`/g)) {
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
            line: row.number,
            message: `path "${token}" does not resolve to a tracked file`,
          });
        }
      }
    }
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
    for (const link of linkTargets(body)) {
      const resolved = resolveLink(current, link.target);
      if (resolved && text.has(resolved) && !reached.has(resolved))
        pending.push(resolved);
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
      (total, source) => total + linkTargets(source.text).length,
      0,
    ),
  };
}
