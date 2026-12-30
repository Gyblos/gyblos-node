import type { CliE2eLanded } from './cli-e2e-landing';
import type { CliE2eCall } from './cli-e2e-rpc-server';
import { CLI_E2E_SLOW } from './cli-e2e-slow';
import { JOURNEY_APP_PATH } from './desktop-journey-rpc';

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
  calls: readonly CliE2eCall[],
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
    const inside = calls.filter(({ from }) => from >= at && from < to);
    const waited = (app: boolean) => {
      const reads = inside.filter(
        ({ path }) => (path === JOURNEY_APP_PATH) === app,
      );
      return `${reads.length} reads in ${seconds(length(joined(reads, gap)))}`;
    };
    parts.push(
      `ours ${seconds(to - at)} (app ${waited(true)}, sellers ${waited(false)})`,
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
