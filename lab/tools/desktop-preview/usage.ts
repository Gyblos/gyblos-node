export * from '@gyblos/desktop/usage-period';

type RequestCost = {
  model: string;
  at: number;
  chargeAtomic: string;
  tokens: number | null;
};

export function modelUsage(
  events: readonly RequestCost[],
  start: number,
  now: number,
) {
  const groups = new Map<
    string,
    {
      model: string;
      requests: number;
      cost: bigint;
      tokens: number;
      measured: number;
    }
  >();
  for (const event of events) {
    if (event.at < start || event.at > now) continue;
    const row = groups.get(event.model) ?? {
      model: event.model,
      requests: 0,
      cost: 0n,
      tokens: 0,
      measured: 0,
    };
    row.requests++;
    row.cost += BigInt(event.chargeAtomic);
    if (event.tokens !== null) {
      row.tokens += event.tokens;
      row.measured++;
    }
    groups.set(event.model, row);
  }
  return [...groups.values()].sort(
    (left, right) => right.requests - left.requests,
  );
}
