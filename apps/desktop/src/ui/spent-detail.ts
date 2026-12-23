import type { BuyerApiKeysSnapshot } from '@gyblos/protocol/buyer-api-keys';

import { MONEY_COPY } from '../money-copy';
import { usdcMint } from '../network/model';
import type { UsdcApiState } from '../usdc-api-model';
import type { X402Result } from '../x402-model';

export function chatSpentAtomic(
  { policy, summary, error }: Pick<X402Result, 'policy' | 'summary' | 'error'>,
  since: number,
) {
  if (
    !policy ||
    !usdcMint(policy.mint) ||
    error ||
    !summary.available ||
    summary.blocked ||
    summary.uncertain
  )
    return null;
  if (summary.active)
    return summary.policy?.policyId === policy.policyId
      ? BigInt(summary.spentAtomic)
      : null;
  return summary.records
    .filter(
      (record) =>
        record.at >= since &&
        record.policy.payer === policy.payer &&
        record.policy.network === policy.network &&
        record.policy.mint === policy.mint,
    )
    .reduce((sum, record) => sum + BigInt(record.chargeAtomic), 0n);
}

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
    (summary.available && (summary.blocked || summary.uncertain)) ||
    (!keys.error && keys.snapshot?.blocked)
  )
    return MONEY_COPY.spentReview;
  const unreadable = !summary.available && (error || policy);
  return unreadable || keys.error
    ? MONEY_COPY.spentUnreadable
    : MONEY_COPY.spent;
}
