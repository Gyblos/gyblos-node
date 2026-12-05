export type PortalUsageKey = {
  id: string;
  name: string;
  spentAtomic: string;
  limitAtomic: string;
  revoked: boolean;
};
export type PortalUsageRetired = {
  count: number;
  spentAtomic: string;
  limitAtomic: string;
  settledAtomic: string;
  approvedAtomic: string;
  tokensIn?: number;
  tokensOut?: number;
};
export type PortalUsageTotals = {
  totalSpentAtomic: string;
  retiredCount: number;
  retiredSpentAtomic: string;
  retiredTokensIn?: number;
  retiredTokensOut?: number;
};
export function portalUsageTotals(snapshot: {
  keys: readonly PortalUsageKey[];
  retired?: PortalUsageRetired;
}): PortalUsageTotals {
  const active = snapshot.keys.reduce(
    (sum, item) => sum + BigInt(item.spentAtomic),
    0n,
  );
  const retired = snapshot.retired;
  return {
    totalSpentAtomic: String(
      active + BigInt(retired ? retired.spentAtomic : '0'),
    ),
    retiredCount: retired ? retired.count : 0,
    retiredSpentAtomic: retired ? retired.spentAtomic : '0',
    ...(retired?.tokensIn !== undefined && {
      retiredTokensIn: retired.tokensIn,
    }),
    ...(retired?.tokensOut !== undefined && {
      retiredTokensOut: retired.tokensOut,
    }),
  };
}
