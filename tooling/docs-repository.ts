import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

export interface DocsIssue {
  source: string;
  line: number;
  message: string;
}

export interface DocsBaseline {
  stackPins: Record<string, readonly string[]>;
  brokenLinks: readonly string[];
  unresolvedPaths: readonly string[];
}

export interface DocsSource {
  path: string;
  text: string;
}

export interface RepositoryScope {
  baseline: DocsBaseline;
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
  linked: DocsSource[];
  docs: DocsSource[];
}

export const BASELINE_PATH = 'tests/support/docs-baseline.json';
export const DOC_SOURCES =
  /^(?:AGENTS\.md|docs\/.+\.md|\.agents\/skills\/.+\.md)$/;
export const DOC_PATH_SOURCES =
  /^(?:AGENTS\.md|docs\/.+\.md|\.agents\/skills\/[^/]+\/SKILL\.md)$/;

export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path.length > 0);
}

export async function readOptional(
  root: string,
  path: string,
): Promise<string> {
  try {
    return await readFile(join(root, path), 'utf8');
  } catch {
    return '';
  }
}

function parseBaseline(raw: string): DocsBaseline {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null)
    throw new Error(`${BASELINE_PATH}: expected an object`);
  const record = value as Record<string, unknown>;
  const stackPins: Record<string, string[]> = {};
  const pins = record.stackPins;
  if (typeof pins !== 'object' || pins === null)
    throw new Error(`${BASELINE_PATH}: stackPins must be an object`);
  for (const [label, versions] of Object.entries(pins)) {
    if (!Array.isArray(versions))
      throw new Error(`${BASELINE_PATH}: stackPins.${label} must be an array`);
    stackPins[label] = versions.filter(
      (version): version is string => typeof version === 'string',
    );
  }
  const list = (key: string): string[] => {
    const entries = record[key];
    if (!Array.isArray(entries))
      throw new Error(`${BASELINE_PATH}: ${key} must be an array`);
    return entries.filter(
      (entry): entry is string => typeof entry === 'string',
    );
  };
  return {
    stackPins,
    brokenLinks: list('brokenLinks'),
    unresolvedPaths: list('unresolvedPaths'),
  };
}

export async function repositoryScope(root: string): Promise<RepositoryScope> {
  const baseline = parseBaseline(
    await readFile(join(root, BASELINE_PATH), 'utf8'),
  );
  const tracked = trackedFiles(root);
  const files = new Set(tracked);
  const directories = new Set<string>();
  for (const path of tracked) {
    let directory = posix.dirname(path);
    while (directory !== '.') {
      directories.add(`${directory}/`);
      directory = posix.dirname(directory);
    }
  }
  const linked: DocsSource[] = [];
  const docs: DocsSource[] = [];
  for (const path of tracked) {
    if (!DOC_SOURCES.test(path)) continue;
    const source = { path, text: await readOptional(root, path) };
    linked.push(source);
    if (/^docs\/.+\.md$/.test(path)) docs.push(source);
  }
  return { baseline, files, directories, linked, docs };
}
