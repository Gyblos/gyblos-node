export const LATENCY_BUDGET = {
  free: { firstTextMs: 2_000, chainReads: 0 },
  cold: { firstTextMs: 10_000, chainReads: 52 },
  warm: { firstTextMs: 4_000, chainReads: 20 },
} as const;

export type LatencyScenario = keyof typeof LATENCY_BUDGET;

export interface LatencySample {
  firstTextMs: number;
  derivedFirstTextMs: number;
  chainReads: number;
  buyerReads: number;
  timedReads: number;
  rpcReads: number;
}

export function latencyFailures(
  samples: Record<LatencyScenario, LatencySample>,
): string[] {
  const failures: string[] = [];
  for (const scenario of Object.keys(LATENCY_BUDGET) as LatencyScenario[]) {
    const sample = samples[scenario];
    const budget = LATENCY_BUDGET[scenario];
    if (sample.rpcReads !== sample.timedReads)
      failures.push(
        `${scenario}: rpc-read counts ${sample.rpcReads} of ${sample.timedReads} chain reads made inside the request`,
      );
    if (!(Math.abs(sample.firstTextMs - sample.derivedFirstTextMs) <= 2))
      failures.push(
        `${scenario}: firstTextMs ${sample.firstTextMs} ms is not the total minus generation and close (${sample.derivedFirstTextMs} ms)`,
      );
    if (!(sample.firstTextMs <= budget.firstTextMs))
      failures.push(
        `${scenario}: time to first text ${sample.firstTextMs} ms is over ${budget.firstTextMs} ms`,
      );
    if (!(sample.chainReads <= budget.chainReads))
      failures.push(
        `${scenario}: ${sample.chainReads} chain reads are over ${budget.chainReads}`,
      );
  }
  return failures;
}
