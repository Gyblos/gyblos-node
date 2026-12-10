// Canonical labels and bounds for the buyer's local financial views.
export const HISTORY_METHOD = {
  ALL: 'All methods',
  USDC: 'USDC',
} as const;
export const HISTORY_RANGE = {
  DAY: '24h',
  WEEK: '7d',
  MONTH: '30d',
  ALL: 'All',
} as const;
export const HISTORY_SOURCE = {
  ALL: 'All usage',
  CHAT: 'Chat',
  AGENTS: 'Agents',
} as const;
export const FINANCIAL_TONE = {
  NEUTRAL: 'neutral',
  INCOMING: 'incoming',
  FAILED: 'failed',
} as const;
export const HISTORY_PAGE_SIZE = { SMALL: 10, MEDIUM: 25, LARGE: 50 } as const;
export const HISTORY = {
  DAY_MS: 86_400_000,
  WEEK_DAYS: 7,
  MONTH_DAYS: 30,
  PAGE_SIZES: [
    HISTORY_PAGE_SIZE.SMALL,
    HISTORY_PAGE_SIZE.MEDIUM,
    HISTORY_PAGE_SIZE.LARGE,
  ],
  PAGE_BUTTONS: 7,
  REFERENCE_PREFIX: 6,
  REFERENCE_SUFFIX: 4,
  REFERENCE_LENGTH: 14,
} as const;
export const HISTORY_RANGE_DAYS = {
  [HISTORY_RANGE.DAY]: 1,
  [HISTORY_RANGE.WEEK]: HISTORY.WEEK_DAYS,
  [HISTORY_RANGE.MONTH]: HISTORY.MONTH_DAYS,
  [HISTORY_RANGE.ALL]: null,
} as const;
export type HistoryMethod =
  (typeof HISTORY_METHOD)[keyof typeof HISTORY_METHOD];
export type HistoryRange = (typeof HISTORY_RANGE)[keyof typeof HISTORY_RANGE];
export type HistorySource =
  (typeof HISTORY_SOURCE)[keyof typeof HISTORY_SOURCE];
export type FinancialTone =
  (typeof FINANCIAL_TONE)[keyof typeof FINANCIAL_TONE];
