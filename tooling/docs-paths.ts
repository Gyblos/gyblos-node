import { proseLines, type DocsIssue } from './docs-repository';

export interface RepositoryTree {
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
}

export const INSTRUCTION_SOURCES =
  /^(?:AGENTS\.md|tests\/README\.md|\.agents\/skills\/[^/]+\/SKILL\.md)$/;

const PATH_TOKEN_EXTENSION =
  /\.(?:css|json|md|mdx|mjs|rs|sh|toml|ts|tsx|txt|yaml|yml)$/;
const PATH_TOKEN_PLACEHOLDER = /[<>{}*$…]/;
const PATH_TOKEN_SEPARATOR = /[\s,()]+/;
const PATH_TOKEN_EXTERNAL = /^[a-z][a-z0-9+.-]*:/i;

function pathToken(raw: string): string {
  return raw
    .replace(/[.,;:]+$/, '')
    .replace(/[#?].*$/, '')
    .replace(/:\d+(?:-\d+)?$/, '');
}

export function instructionPathIssues(
  text: string,
  source: string,
  tree: RepositoryTree,
): DocsIssue[] {
  const tops = new Set(
    [...tree.files, ...tree.directories].map(
      (path) => path.split('/')[0] ?? '',
    ),
  );
  const folders = new Set(
    [...tree.directories].map(
      (path) => path.replace(/\/$/, '').split('/').pop() ?? '',
    ),
  );
  const tracked = [...tree.files];
  const resolves = (token: string) =>
    tree.files.has(token) ||
    tree.directories.has(`${token.replace(/\/$/, '')}/`);
  const nearMiss = (token: string) => {
    const bare = token.replace(/\/$/, '');
    return tracked.some(
      (path) => path.endsWith(`/${bare}`) || path.includes(`/${bare}/`),
    );
  };
  const issues: DocsIssue[] = [];
  const reported = new Set<string>();
  for (const row of proseLines(text))
    for (const match of row.line.matchAll(/`([^`\n]+)`/g))
      for (const raw of (match[1] ?? '').split(PATH_TOKEN_SEPARATOR)) {
        const token = pathToken(raw);
        if (!token.includes('/')) continue;
        if (
          PATH_TOKEN_PLACEHOLDER.test(token) ||
          PATH_TOKEN_EXTERNAL.test(token)
        )
          continue;
        if (/^[/~]|^\.\./.test(token)) continue;
        const first = token.split('/')[0] ?? '';
        const named = PATH_TOKEN_EXTENSION.test(token) || token.endsWith('/');
        if (!named && !tops.has(first)) continue;
        if (resolves(token)) continue;
        if (!tops.has(first) && !folders.has(first) && !nearMiss(token))
          continue;
        const key = `${row.number}:${token}`;
        if (reported.has(key)) continue;
        reported.add(key);
        issues.push({
          source,
          line: row.number,
          message: `path "${token}" does not resolve from the repository root`,
        });
      }
  return issues;
}
