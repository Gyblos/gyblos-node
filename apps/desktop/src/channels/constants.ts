import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';

export const CHANNEL_LIST_DIAGNOSTICS = {
  component: 'desktop-channels',
  operation: 'list',
  level: DIAGNOSTIC_LEVELS.ERROR,
} as const;
export const CHANNEL_LIST_PHASES = {
  LIST: 'list',
  ELSEWHERE: 'elsewhere',
} as const;
export type ChannelListPhase =
  (typeof CHANNEL_LIST_PHASES)[keyof typeof CHANNEL_LIST_PHASES];
export const CHANNEL_LIST_CODES = {
  LIST_FAILED: 'CHANNEL_LIST_FAILED',
  ELSEWHERE_UNREAD: 'CHANNEL_ELSEWHERE_UNREAD',
} as const;
export const WALLET_SCAN = { retryMs: 10_000, maxAgeMs: 60_000 } as const;
export const CHANNEL_CLOSE_DIAGNOSTICS = {
  component: 'desktop-channels',
  operation: 'close',
  level: DIAGNOSTIC_LEVELS.ERROR,
} as const;
export const CHANNEL_CLOSE_PHASES = {
  CLOSE: 'close',
  LATE_WITHDRAW: 'late-withdraw',
  RETRY: 'retry',
} as const;
export type ChannelClosePhase =
  (typeof CHANNEL_CLOSE_PHASES)[keyof typeof CHANNEL_CLOSE_PHASES];
export const CHANNEL_CLOSE_CODES = {
  CLOSE_FAILED: 'CHANNEL_CLOSE_FAILED',
  RETRY_FAILED: 'CHANNEL_RETRY_FAILED',
} as const;
const CLOSE_REPLY_MS =
  BATCH_SESSION_DEFAULTS.closeMs + 2 * BATCH_SESSION_DEFAULTS.operationMs;
export const CHANNEL_CLOSE_LIMITS = {
  replyMs: CLOSE_REPLY_MS,
  lateMs: 2 * CLOSE_REPLY_MS,
} as const;
