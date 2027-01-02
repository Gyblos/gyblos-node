import { MANAGED_POLICY } from '../constants';

export const MERCHANT_BATCH = {
  windowMs: 8,
  maxLines: MANAGED_POLICY.maxParallel,
} as const;
export const MERCHANT_CLOSE = 'close';
