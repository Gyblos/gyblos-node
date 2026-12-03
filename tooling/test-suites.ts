export const TEST_SUITES = {
  product: ['tests/*.test.ts', 'packages/*/test/**/*.test.ts'],
  lab: ['tests/lab/**/*.test.ts'],
  all: ['tests/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
} as const;

export type TestSuite = keyof typeof TEST_SUITES;

export function testConcurrency(parallelism: number): number {
  return Math.min(16, Math.max(4, parallelism * 2));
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
