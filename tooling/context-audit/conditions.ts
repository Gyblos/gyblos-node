import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { CORPUS_PROBE_BYTES } from './constants';

export const CONDITIONS = ['A', 'B', 'C'] as const;
export type Condition = (typeof CONDITIONS)[number];

export const CORPUS_PATHS = [
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'docs',
  '.agents/skills',
] as const;

export const STUBBED_DOCS = [
  'docs/configuration.md',
  'docs/metrics-collector.md',
  'docs/discovery-index.md',
] as const;

export const SET_B_REF = '7c2e91d';

export interface InstallOptions {
  repo: string;
  worktree: string;
  condition: Condition;
  base: string;
  setBRef: string;
}

function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: CORPUS_PROBE_BYTES,
  });
}

export function conditionRef(condition: Condition, base: string, setB: string) {
  return condition === 'A' ? base : setB;
}

function stubFor(path: string): string {
  const name = path.split('/').pop() ?? path;
  return [
    `# ${name}`,
    '',
    'This page is condensed for the context-window experiment. Read the owning source',
    'and schema for every field, route and default:',
    '`packages/node/src/node-config-fields.ts`,',
    '`apps/metrics-collector/src/constants.ts` and',
    '`apps/discovery-index/src/constants.ts`.',
    '',
  ].join('\n');
}

function walkFiles(root: string, current = root): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) found.push(...walkFiles(root, path));
    else found.push(relative(root, path));
  }
  return found;
}

function pruneToRef(repo: string, worktree: string, ref: string): void {
  const kept = new Set(
    git(repo, ['ls-tree', '-r', '--name-only', ref, '--', ...CORPUS_PATHS])
      .split('\n')
      .filter(Boolean),
  );
  for (const path of CORPUS_PATHS) {
    const absolute = join(worktree, path);
    let isDirectory = false;
    try {
      isDirectory = statSync(absolute).isDirectory();
    } catch {
      continue;
    }
    const files = isDirectory ? walkFiles(absolute) : [''];
    for (const file of files) {
      const target = file === '' ? path : `${path}/${file}`;
      if (!kept.has(target)) rmSync(join(worktree, target), { force: true });
    }
  }
}

export function installCondition(options: InstallOptions): void {
  const ref = conditionRef(options.condition, options.base, options.setBRef);
  const archive = execFileSync(
    'git',
    ['-C', options.repo, 'archive', ref, '--', ...CORPUS_PATHS],
    { maxBuffer: CORPUS_PROBE_BYTES },
  );
  execFileSync('tar', ['-x', '-C', options.worktree], { input: archive });
  pruneToRef(options.repo, options.worktree, ref);
  if (options.condition !== 'C') return;
  for (const path of STUBBED_DOCS)
    writeFileSync(join(options.worktree, path), stubFor(path));
}

export function corpusBytes(
  repo: string,
  condition: Condition,
  base: string,
  setB: string,
): number {
  const ref = conditionRef(condition, base, setB);
  const listing = git(repo, [
    'ls-tree',
    '-r',
    '-l',
    ref,
    '--',
    ...CORPUS_PATHS,
  ]);
  return listing
    .split('\n')
    .filter(Boolean)
    .reduce((total, line) => {
      const fields = line.split(/\s+/);
      const size = Number(fields[3]);
      return Number.isFinite(size) ? total + size : total;
    }, 0);
}
