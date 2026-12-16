import { basename } from 'node:path';

import { TEST_SUITES, type TestSuite } from './test-suites';

export type SuiteName =
  Exclude<TestSuite, 'all'> | 'tooling' | 'docs' | 'shell';

export interface FallbackSuite {
  patterns: readonly string[];
  scripts?: readonly string[];
}

export const FALLBACK_SUITES: Record<SuiteName, FallbackSuite> = {
  product: { patterns: TEST_SUITES.product },
  lab: { patterns: TEST_SUITES.lab },
  tooling: { patterns: ['tooling/**/*.test.ts'] },
  docs: { patterns: ['tests/docs-*.test.ts'] },
  shell: {
    patterns: [],
    scripts: [
      '.github/scripts/test-ci-changes.sh',
      '.github/scripts/test-ci-check-result.sh',
      '.github/scripts/test-wait-windows-package.sh',
    ],
  },
};

export const TEST_FILE = /\.test\.ts$/;
const SOURCE_EXTENSION = /\.(?:ts|tsx|mts|cts)$/;
const PACKAGE_ENTRY = /^packages\/([^/]+)\/src\/(?:.*\/)?index\.ts$/;
const LAB_PATH = /^(?:lab|tests\/lab)\//;
const DOCS_PATH = /^(?:docs|\.agents|\.claude|apps\/docs)\//;
const TOOLING_PATH = /^(?:\.github|scripts|tooling|patches)\//;
const DOCUMENT = /\.(?:md|mdx)$/;
const SHELL = /\.sh$/;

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
  const area = areaOf(path);
  return testFiles.filter((file) => {
    if (areaOf(file) !== area) return false;
    const candidate = testName(file);
    return candidate === name || candidate.endsWith(`-${name}`);
  });
}

export function packageEntry(path: string): string | undefined {
  return PACKAGE_ENTRY.exec(path)?.[1];
}

export function areaOf(path: string): SuiteName {
  if (LAB_PATH.test(path)) return 'lab';
  if (SHELL.test(path)) return 'shell';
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
    const entry = packageEntry(path);
    const covering = TEST_FILE.test(path)
      ? [path]
      : entry === undefined
        ? sameNameTests(path, testFiles)
        : testFiles.filter((file) =>
            file.startsWith(`packages/${entry}/test/`),
          );
    if (covering.length === 0 && entry !== undefined)
      covering.push(...sameNameTests(path, testFiles));
    if (covering.length === 0) {
      fallbacks.push({ path, suite: areaOf(path) });
      continue;
    }
    changes.push({ path, tests: [...new Set(covering)].sort() });
    for (const file of covering) tests.add(file);
  }
  return { changes, fallbacks, tests: [...tests].sort() };
}
