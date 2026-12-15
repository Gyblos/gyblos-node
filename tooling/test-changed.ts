import { basename } from 'node:path';

export type SuiteName = 'product' | 'lab' | 'tooling' | 'docs';

export const FALLBACK_PATTERNS = {
  product: ['tests/*.test.ts', 'packages/*/test/**/*.test.ts'],
  lab: ['tests/lab/**/*.test.ts'],
  tooling: ['tooling/**/*.test.ts'],
  docs: ['tests/docs-*.test.ts', 'apps/docs/test/*.test.ts'],
} as const satisfies Record<SuiteName, readonly string[]>;

export const TEST_FILE = /\.test\.ts$/;
const SOURCE_EXTENSION = /\.(?:ts|tsx|mts|cts)$/;
const PACKAGE_ENTRY = /^packages\/([^/]+)\/src\/(?:.*\/)?index\.ts$/;
const LAB_PATH = /^(?:lab|tests\/lab)\//;
const DOCS_PATH = /^(?:docs|\.agents|\.claude|apps\/docs)\//;
const TOOLING_PATH = /^(?:\.github|scripts|tooling|patches)\//;
const DOCUMENT = /\.(?:md|mdx)$/;

export interface Fallback {
  path: string;
  suite: SuiteName;
}

export interface ChangeEntry {
  path: string;
  tests: string[];
}

export interface TestSelection {
  changes: ChangeEntry[];
  fallbacks: Fallback[];
  tests: string[];
}

export function testName(path: string): string {
  return basename(path).replace(TEST_FILE, '');
}

export function sourceName(path: string): string {
  return basename(path).replace(SOURCE_EXTENSION, '');
}

export function sameNameTests(
  path: string,
  testFiles: readonly string[],
): string[] {
  const name = sourceName(path);
  if (name.length === 0) return [];
  return testFiles.filter((file) => {
    const candidate = testName(file);
    return candidate === name || candidate.endsWith(`-${name}`);
  });
}

export function packageEntry(path: string): string | undefined {
  return PACKAGE_ENTRY.exec(path)?.[1];
}

export function fallbackSuite(path: string): SuiteName {
  if (LAB_PATH.test(path)) return 'lab';
  if (DOCUMENT.test(path) || DOCS_PATH.test(path)) return 'docs';
  if (TOOLING_PATH.test(path) || !path.includes('/')) return 'tooling';
  if (basename(path) === 'package.json') return 'tooling';
  return 'product';
}

export function selectTests(
  changed: readonly string[],
  testFiles: readonly string[],
): TestSelection {
  const changes: ChangeEntry[] = [];
  const fallbacks: Fallback[] = [];
  const tests = new Set<string>();
  for (const path of [...new Set(changed)].sort()) {
    const covering = TEST_FILE.test(path)
      ? [path]
      : sameNameTests(path, testFiles);
    const entry = packageEntry(path);
    if (covering.length === 0 && entry !== undefined)
      covering.push(
        ...testFiles.filter((file) =>
          file.startsWith(`packages/${entry}/test/`),
        ),
      );
    if (covering.length === 0) {
      fallbacks.push({ path, suite: fallbackSuite(path) });
      continue;
    }
    changes.push({ path, tests: [...new Set(covering)].sort() });
    for (const file of covering) tests.add(file);
  }
  return { changes, fallbacks, tests: [...tests].sort() };
}
