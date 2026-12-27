export const UNOPENED_QUOTE_RETRIES = 3;
export const ENGINE_FAILURE = {
  PAUSES_MS: { FIRST: 2_000, SECOND: 5_000, THIRD: 15_000 },
  PRICE_MS: 10_000,
} as const;
export const PAID_REQUOTE_DIAGNOSTICS = {
  component: 'buyer-paid',
  operation: 'requote',
  phases: { SELECT: 'select', REREAD: 'reread', ATTEMPT: 'attempt' },
} as const;
