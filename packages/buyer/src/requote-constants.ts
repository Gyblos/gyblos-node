export const UNOPENED_QUOTE_RETRIES = 3;
export const ENGINE_FAILURE_PAUSES_MS = [2_000, 5_000, 15_000] as const;
export const PAID_REQUOTE_DIAGNOSTICS = {
  component: 'buyer-paid',
  operation: 'requote',
  phases: { SELECT: 'select', REREAD: 'reread', ATTEMPT: 'attempt' },
} as const;
