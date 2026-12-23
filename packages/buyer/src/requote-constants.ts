export const UNOPENED_QUOTE_RETRIES = 3;
export const PAID_REQUOTE_DIAGNOSTICS = {
  component: 'buyer-paid',
  operation: 'requote',
  phases: { SELECT: 'select', REREAD: 'reread', ATTEMPT: 'attempt' },
} as const;
