export const DESKTOP_RECOVERY = {
  LIST_CHANNEL: 'desktop:recovery-list',
  START_CHANNEL: 'desktop:recovery-start',
  OPEN_CHANNEL: 'desktop:recovery-open',
  MAX_BYTES: 65536,
  LAMPORTS_PER_SIGNATURE: 5000,
  CLOSE_TRANSACTIONS: 2,
  RUN_MS: 180000,
  RETRY_SECONDS: 30,
  MS_PER_SECOND: 1000,
} as const;
