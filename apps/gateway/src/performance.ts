import { z } from 'zod/mini';

import { LIMITS, OBSERVATION } from './constants';

const nullable = z.nullable(z.number());
const quantiles = {
  p50: nullable,
  p90: nullable,
  p95: nullable,
  p99: nullable,
};
const measurement = z.object({
  ...quantiles,
  samples: z.number(),
  eligible: z.number(),
  coverage: nullable,
  low: z.boolean(),
});
const breakdown = z.object({
  total: z.number(),
  success: z.number(),
  interrupted: z.number(),
  cancelled: z.number(),
  errors: z.number(),
  missing: z.number(),
  incomplete: z.number(),
  beforeOutput: z.number(),
  review: z.number(),
  first: measurement,
  text: measurement,
  reasoning: measurement,
  tool: measurement,
  duration: measurement,
  tps: measurement,
  interruptedFirst: measurement,
  cancelledFirst: measurement,
  cached: nullable,
  reasoningTokens: nullable,
});
const bucket = z.object({
  ...quantiles,
  start: z.number(),
  samples: z.number(),
  eligible: z.number(),
  overflow: z.number(),
  counts: z.array(z.number()),
});
export const performanceReport = z.object({
  version: z.literal(OBSERVATION.version),
  overall: breakdown,
  groups: z.array(z.object({ label: z.string(), metrics: breakdown })),
  access: z.array(
    z.object({
      kind: z.enum([OBSERVATION.models, OBSERVATION.refusal]),
      code: z.number(),
      total: z.number(),
    }),
  ),
  firstOutput: z.object({ days: z.array(bucket), hours: z.array(bucket) }),
  truncated: z.boolean(),
});
export type PerformanceReport = z.infer<typeof performanceReport>;
export type Breakdown = PerformanceReport['overall'];
const [median, high, tail, extreme] = OBSERVATION.ranks;
function ranks(count: number, at: (position: number) => number | null) {
  const rank = (percent: number) =>
    count ? at(Math.ceil((count * percent) / OBSERVATION.small)) : null;
  return {
    p50: rank(median),
    p90: rank(high),
    p95: rank(tail),
    p99: rank(extreme),
  };
}
export function percentiles(values: (number | null)[]) {
  const sorted = values
    .filter((value) => value !== null)
    .filter((value) => Number.isFinite(value) && value >= 0)
    .sort((left, right) => left - right);
  const samples = sorted.length;
  return {
    ...ranks(samples, (index) => sorted[index - 1] ?? null),
    samples,
    eligible: values.length,
    coverage: values.length ? samples / values.length : null,
    low: samples < OBSERVATION.small,
  };
}
function empty(start: number) {
  return {
    start,
    counts: OBSERVATION.bounds.map(() => 0),
    overflow: 0,
    samples: 0,
    eligible: 0,
  };
}
type Histogram = ReturnType<typeof empty>;
function windowFor(
  store: Map<number, Histogram>,
  time: number,
  period: number,
) {
  const start = time - (time % period);
  const bin = store.get(start) ?? empty(start);
  store.set(start, bin);
  return bin;
}
function windows(store: Map<number, Histogram>) {
  return Array.from(store.values())
    .sort((left, right) => left.start - right.start)
    .map((bin) => ({
      ...bin,
      ...ranks(bin.samples, (position) => {
        let cumulative = 0;
        for (const [index, count] of bin.counts.entries()) {
          cumulative += count;
          if (cumulative >= position) return OBSERVATION.bounds[index] ?? null;
        }
        return null;
      }),
    }));
}
export function distribution(
  rows: { started: number; first: number | null }[],
) {
  const hours = new Map<number, Histogram>();
  const days = new Map<number, Histogram>();
  for (const { started, first } of rows) {
    const hour = windowFor(hours, started, OBSERVATION.hour);
    hour.eligible++;
    if (first === null) continue;
    hour.samples++;
    const index = OBSERVATION.bounds.findIndex((bound) => first <= bound);
    if (index < 0) hour.overflow++;
    else hour.counts[index] = (hour.counts[index] ?? 0) + 1;
  }
  for (const hour of hours.values()) {
    const date = windowFor(days, hour.start, LIMITS.day);
    date.samples += hour.samples;
    date.eligible += hour.eligible;
    date.overflow += hour.overflow;
    for (const [index, count] of hour.counts.entries())
      date.counts[index] = (date.counts[index] ?? 0) + count;
  }
  return { hours: windows(hours), days: windows(days) };
}
