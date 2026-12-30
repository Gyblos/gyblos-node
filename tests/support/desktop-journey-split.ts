import type { CliE2eLanded } from './cli-e2e-landing';
import { CLI_E2E_SLOW } from './cli-e2e-slow';
import type { JourneyCall } from './desktop-journey-rpc';

interface Span {
  from: number;
  to: number;
}

const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;

export function joined(spans: readonly Span[], { from, to }: Span) {
  const inside = spans
    .map((span) => ({
      from: Math.max(from, span.from),
      to: Math.min(to, span.to),
    }))
    .filter((span) => span.to > span.from)
    .sort((left, right) => left.from - right.from);
  const whole: Span[] = [];
  for (const span of inside) {
    const last = whole.at(-1);
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else whole.push(span);
  }
  return whole;
}

const length = (spans: readonly Span[]) =>
  spans.reduce((sum, { from, to }) => sum + to - from, 0);

export function journeySplit(
  asked: Span,
  landings: readonly CliE2eLanded[],
  calls: readonly JourneyCall[],
) {
  const waits = joined(
    landings.map(({ sentAt, landedAt }) => ({
      from: sentAt,
      to: landedAt + CLI_E2E_SLOW.finalMs,
    })),
    asked,
  );
  const parts: string[] = [];
  let at = asked.from;
  const ours = (to: number) => {
    const gap = { from: at, to };
    const reads = calls.filter(({ from }) => from >= at && from < to);
    parts.push(
      `ours ${seconds(to - at)} (${reads.length} reads, ${seconds(length(joined(reads, gap)))} waiting for them)`,
    );
  };
  for (const { from, to } of waits) {
    ours(from);
    parts.push(`chain ${seconds(to - from)}`);
    at = to;
  }
  ours(asked.to);
  const chain = length(waits);
  return `chain ${seconds(chain)}, ours ${seconds(asked.to - asked.from - chain)}: ${parts.join(', ')}`;
}
