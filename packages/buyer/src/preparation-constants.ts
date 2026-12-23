import { BUYER_OPENING_RECONCILE_DIAGNOSTICS } from './constants';

export const UNOPENED_QUOTE_RETRIES = 3;

export const BUYER_CHANNEL_PREPARATION_DIAGNOSTICS = {
  component: BUYER_OPENING_RECONCILE_DIAGNOSTICS.component,
  operation: 'prepare-channel',
  phases: { PREPARE: 'prepare' },
  codes: BUYER_OPENING_RECONCILE_DIAGNOSTICS.codes,
} as const;
