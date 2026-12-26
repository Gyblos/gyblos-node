import { MANAGED_POLICY } from '../constants';

export const MERCHANT_BATCH = {
  domain: 'gyblos/merchant-batch/v1\n',
  lineDomain: 'gyblos/merchant-line/v1\n',
  windowMs: 8,
  maxLines: MANAGED_POLICY.maxParallel,
} as const;
export const MERCHANT_CLOSE = 'close';
