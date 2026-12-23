export const CLI_E2E_PASS = {
  mark: 'CLI_E2E_PASS_RECORD',
  slowEnv: 'CLI_E2E_SLOW_CHAIN',
  slowCaseFactor: 3,
  quietCheckMs: 15_000,
} as const;

export const CLI_E2E_SLOW_CHAIN = process.env[CLI_E2E_PASS.slowEnv] !== '0';

export const CLI_E2E_SLOW_TIMES = {
  landMs: 2_000,
  finalMs: 13_000,
  replyMs: 150,
} as const;
