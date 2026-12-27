import { LIMITS, MANAGED_POLICY } from '../constants';

const executionMs = LIMITS.cliTimeout + 2 * LIMITS.controlTimeout;
export const MERCHANT_BATCH = {
  executionMs,
  reservationMs: LIMITS.controlTimeout + executionMs,
  windowMs: 8,
  maxLines: MANAGED_POLICY.maxParallel,
} as const;
export const MERCHANT_CLOSE = 'close';
