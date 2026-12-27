export const LATENCY_BUDGET = {
  free: { firstTextMs: 8_000, timedReads: 0, chainReads: 0 },
  cold: { overFreeMs: 10_000, timedReads: 14, chainReads: 36 },
  warm: { overFreeMs: 4_000, timedReads: 7, chainReads: 8 },
} as const;
export const SLOW_CHAIN_LATENCY_BUDGET = {
  ...LATENCY_BUDGET,
  cold: { overFreeMs: 40_000, timedReads: 60, chainReads: 90 },
} as const;
type LatencyBudget = typeof LATENCY_BUDGET | typeof SLOW_CHAIN_LATENCY_BUDGET;

export type LatencyScenario = keyof typeof LATENCY_BUDGET;

export interface LatencySample {
  firstTextMs: number;
  derivedFirstTextMs: number;
  chainReads: number;
  buyerReads: number;
  sellerReads: number;
  timedReads: number;
  rpcReads: number;
}

function timeFailure(
  scenario: LatencyScenario,
  samples: Record<LatencyScenario, LatencySample>,
  limits: LatencyBudget,
) {
  const reference = samples.free.firstTextMs;
  const firstText = samples[scenario].firstTextMs;
  if (scenario === 'free') {
    const ceiling = limits.free.firstTextMs;
    return firstText > ceiling
      ? `free: time to first text ${firstText} ms is over ${ceiling} ms`
      : undefined;
  }
  if (!Number.isFinite(reference)) return undefined;
  const over = limits[scenario].overFreeMs;
  if (!(firstText <= reference + over))
    return `${scenario}: time to first text ${firstText} ms is over the free answer of the same run (${reference} ms) plus ${over} ms`;
  if (scenario === 'warm' && !(firstText < samples.cold.firstTextMs))
    return `warm: time to first text ${firstText} ms is not below the cold answer (${samples.cold.firstTextMs} ms)`;
  return undefined;
}

export function latencyFailures(
  samples: Record<LatencyScenario, LatencySample>,
  limits: LatencyBudget = LATENCY_BUDGET,
): string[] {
  const failures: string[] = [];
  for (const scenario of Object.keys(LATENCY_BUDGET) as LatencyScenario[]) {
    const sample = samples[scenario];
    const budget = limits[scenario];
    if (sample.chainReads !== sample.buyerReads + sample.sellerReads)
      failures.push(
        `${scenario}: ${sample.chainReads} chain reads are not the buyer's ${sample.buyerReads} plus the sellers' ${sample.sellerReads}`,
      );
    if (sample.rpcReads !== sample.timedReads)
      failures.push(
        `${scenario}: rpc-read counts ${sample.rpcReads} of ${sample.timedReads} chain reads made inside the request`,
      );
    if (!(Math.abs(sample.firstTextMs - sample.derivedFirstTextMs) <= 2))
      failures.push(
        `${scenario}: firstTextMs ${sample.firstTextMs} ms is not the total minus generation and close (${sample.derivedFirstTextMs} ms)`,
      );
    const slow = timeFailure(scenario, samples, limits);
    if (slow !== undefined) failures.push(slow);
    if (!(sample.timedReads <= budget.timedReads))
      failures.push(
        `${scenario}: the buyer made ${sample.timedReads} chain reads inside the request, over ${budget.timedReads}`,
      );
    if (!(sample.chainReads <= budget.chainReads))
      failures.push(
        `${scenario}: ${sample.chainReads} chain reads are over ${budget.chainReads}`,
      );
  }
  return failures;
}
