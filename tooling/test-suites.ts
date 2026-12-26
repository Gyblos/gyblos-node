export const TEST_SUITES = {
  product: ['tests/*.test.ts', 'packages/*/test/**/*.test.ts'],
  lab: ['tests/lab/**/*.test.ts'],
  all: ['tests/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
} as const;

export type TestSuite = keyof typeof TEST_SUITES;

const MIN_WORKERS = 4;
const MAX_WORKERS = 8;

export function testConcurrency(parallelism: number): number {
  return Math.min(MAX_WORKERS, Math.max(MIN_WORKERS, parallelism * 2));
}

export function isTestSuite(value: string | undefined): value is TestSuite {
  return value !== undefined && Object.hasOwn(TEST_SUITES, value);
}

export function suiteArguments(
  suite: TestSuite,
  extra: readonly string[],
  parallelism: number,
): string[] {
  return [
    '--import',
    'tsx',
    '--test',
    `--test-concurrency=${testConcurrency(parallelism)}`,
    ...TEST_SUITES[suite],
    ...extra,
  ];
}
