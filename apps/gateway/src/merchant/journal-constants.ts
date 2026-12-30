export const JOURNAL_PHASE = {
  INTENT: 'intent',
  RESERVED: 'reserved',
  READY: 'ready',
  APPROVED: 'approved',
  ACKNOWLEDGED: 'acknowledged',
  DECLINED: 'declined',
} as const;
export type JournalPhase = (typeof JOURNAL_PHASE)[keyof typeof JOURNAL_PHASE];
export const JOURNAL_SETTINGS = {
  version: 2,
  timeoutMs: 3000,
  groupMs: 2,
} as const;
