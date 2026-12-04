export type CrewUsageKey = {
  id: string;
  name: string;
  spentAtomic: string;
  limitAtomic: string;
  revoked: boolean;
};
export type CrewUsageRetired = {
  count: number;
  spentAtomic: string;
  limitAtomic: string;
  settledAtomic: string;
  approvedAtomic: string;
};
export type CrewUsageTotals = {
  totalSpentAtomic: string;
  retiredCount: number;
  retiredSpentAtomic: string;
};
export function crewUsageTotals(snapshot: {
  keys: readonly CrewUsageKey[];
  retired?: CrewUsageRetired;
}): CrewUsageTotals {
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
  };
}
