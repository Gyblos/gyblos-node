import type { BuyerApiKeysSnapshot } from '@gyblos/protocol/buyer-api-keys';

import { MONEY_COPY } from '../money-copy';
import type { UsdcApiState } from '../usdc-api-model';
import type { X402Result } from '../x402-model';

export function spentDetail({
  known,
  settled,
  buyer,
  keys,
}: {
  known: boolean;
  settled: boolean;
  buyer: Pick<X402Result, 'policy' | 'summary' | 'error'>;
  keys: Pick<UsdcApiState, 'policyId' | 'error'> & {
    snapshot: Pick<BuyerApiKeysSnapshot, 'blocked'> | null;
  };
}) {
  const { policy, summary, error } = buyer;
  if (known || !settled) return MONEY_COPY.spent;
  if (
    (summary.available && summary.blocked) ||
    (!keys.error && keys.snapshot?.blocked)
  )
    return MONEY_COPY.spentReview;
  const unreadable = !summary.available && (error || policy);
  return unreadable || keys.error
    ? MONEY_COPY.spentUnreadable
    : MONEY_COPY.spent;
}
