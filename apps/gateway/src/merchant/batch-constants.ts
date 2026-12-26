import { MANAGED_POLICY } from '../constants';

export const MERCHANT_BATCH = {
  domain: 'gyblos/merchant-batch/v1\n',
  maxLines: MANAGED_POLICY.maxParallel,
} as const;
