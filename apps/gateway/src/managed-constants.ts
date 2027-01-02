export const MANAGED_FEE_BPS = 550;
export const RECEIPT_RECOVERY = {
  cron: '*/2 * * * *',
  parallel: 4,
  cancelledChecks: 4,
  lookups: 12,
  releases: 4096,
} as const;
