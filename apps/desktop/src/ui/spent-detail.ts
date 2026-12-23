import type { BuyerApiKeysSnapshot } from '@gyblos/protocol/buyer-api-keys';

import { usdcDigits } from '../funding/model';
import { MONEY_COPY } from '../money-copy';
import { usdcMint } from '../network/model';
import { spendingScope } from '../spending-scope';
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

export function confirmingSpend(
  buyer: Pick<X402Result, 'policy' | 'summary' | 'error'>,
  since: number,
) {
  const { policy, summary } = buyer;
  const { uncertain, ...settled } = summary;
  if (!policy || !uncertain) return null;
  const knownAtomic = chatSpentAtomic({ ...buyer, summary: settled }, since);
  if (knownAtomic === null || uncertain.some(({ scope }) => !scope))
    return null;
  const scope = spendingScope(policy);
  const upToAtomic = uncertain
    .filter(
      (row) =>
        row.scope === scope &&
        (!summary.active || row.sessionId === summary.sessionId),
    )
    .reduce((sum, row) => sum + BigInt(row.maxAtomic), 0n);
  return { knownAtomic, upToAtomic };
}

export function spentFigure({
  total,
  keySpent,
  since,
  ...detail
}: Omit<Parameters<typeof spentDetail>[0], 'known'> & {
  total: bigint | null;
  keySpent: bigint | null;
  since: number;
}) {
  const known = total !== null;
  const open =
    known || keySpent === null ? null : confirmingSpend(detail.buyer, since);
  if (!open || keySpent === null)
    return { atomic: total, detail: spentDetail({ ...detail, known }) };
  return {
    atomic: open.knownAtomic + keySpent,
    detail:
      open.upToAtomic > 0n
        ? MONEY_COPY.confirming(usdcDigits(String(open.upToAtomic)))
        : MONEY_COPY.spent,
  };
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
