import type { Figure, SidesFigure } from '../components/board/constants';
import { figureText } from '../components/board/figure-text';
import type { BuyerCount } from './collector-shape';
import {
  DISPLAY,
  FIRST_SPEED_BOUND,
  LATENCY_BUCKETS_MS,
  UNITS,
} from './constants';
import { usdcDecimal } from './format';
import { mergedLatency, type Histogram, type LatencyBound } from './latency';

const LAST_BOUND_MS = LATENCY_BUCKETS_MS.at(-1) ?? 0;
const BELOW_COMPLETE = 0.999;
const ABOVE_NONE = 0.001;
const COMPACT_FROM = 1_000_000;

export const countFigure = (value: number | null): Figure | null =>
  value === null
    ? null
    : { value, kind: value >= COMPACT_FROM ? 'compact' : 'count' };

export const buyersFigure = (side: BuyerCount | null): Figure | null =>
  side?.withheld
    ? { value: DISPLAY.minPublicBuyers, kind: 'count', prefix: '< ' }
    : countFigure(side?.buyers ?? null);

export const usdPerMtok = (atomic: string | bigint) =>
  Number(usdcDecimal(BigInt(atomic)));

export const usdcFigure = (atomic: bigint | null): Figure | null =>
  atomic === null ? null : { value: usdcDecimal(atomic), kind: 'usdc' };

export const rateFigure = (ratio: number | null): Figure | null =>
  ratio === null
    ? null
    : {
        value:
          ratio > 0 && ratio < 1
            ? Math.max(ABOVE_NONE, Math.min(ratio, BELOW_COMPLETE))
            : ratio,
        kind: 'percent',
        ...(ratio > 0 && ratio < ABOVE_NONE && { prefix: '< ' }),
      };

export function latencyFigure(bound: LatencyBound): Figure | null {
  if (bound === null) return null;
  const above = bound === 'above';
  const ms = above ? LAST_BOUND_MS : bound;
  const inSeconds = ms >= UNITS.msPerSecond;
  return {
    value: inSeconds ? ms / UNITS.msPerSecond : ms,
    kind: 'count',
    prefix: above ? '≥ ' : '< ',
    suffix: inSeconds ? ' s' : ' ms',
  };
}

export const floorFigure = (
  figure: Figure | null,
  exact: boolean,
): Figure | null =>
  exact || !figure
    ? figure
    : Number(figure.value)
      ? { ...figure, prefix: '≥ ' }
      : null;

export const speedFigure = (value: number | null): Figure | null =>
  value === null
    ? null
    : value === 0
      ? { value: FIRST_SPEED_BOUND, kind: 'count', prefix: '< ' }
      : { value, kind: 'count', prefix: '≥ ' };

export const figureLabel = (figure: Figure | null) =>
  figure
    ? `${figure.prefix ?? ''}${figureText(figure.value, figure.kind)}${figure.suffix ?? ''}`
    : '–';

export function sidesFigure(
  paid: Figure | null,
  free: Figure | null,
  apart = false,
): SidesFigure | null {
  if (!paid && !free) return null;
  return !apart && paid && free && figureLabel(paid) === figureLabel(free)
    ? { single: paid }
    : { paid, free };
}

export const requestsFigure = (
  paid: number,
  free: number,
  known: boolean,
): SidesFigure | null => {
  const some = (requests: number) => (requests ? countFigure(requests) : null);
  return (
    sidesFigure(some(paid), some(free), true) ??
    (known ? { single: { value: 0, kind: 'count' } } : null)
  );
};

export const uptimeFill = (ratio: number) =>
  Array.from({ length: DISPLAY.weekWindow }, (_, index) =>
    Math.min(1, Math.max(0, ratio * DISPLAY.weekWindow - index)),
  );

export function p95Text(paid: Histogram | null, free: Histogram | null) {
  const read = (latency: Histogram | null) => {
    const bound = mergedLatency([latency], DISPLAY.p95);
    return bound === null ? null : figureLabel(latencyFigure(bound));
  };
  const [paidText, freeText] = [read(paid), read(free)];
  if (paidText && freeText && paidText !== freeText)
    return `p95 ${paidText} paid, ${freeText} free`;
  const text = paidText ?? freeText;
  return text && `p95 ${text}`;
}

const typedTokens = (text: string) => Number(text.replaceAll(/\D/g, ''));

export const pricesDiffer = (
  prices: readonly { input: number; output: number }[],
) =>
  prices.some(
    ({ input, output }) =>
      input !== prices[0]?.input || output !== prices[0].output,
  );

export function costFigure(
  perMtok: readonly { input: number; output: number }[],
  input: string,
  output: string,
): Figure {
  const cost = Math.min(
    ...perMtok.map(
      (price) =>
        (typedTokens(input) * price.input +
          typedTokens(output) * price.output) /
        UNITS.tokensPerMtok,
    ),
  );
  return cost > 0 && cost < UNITS.smallestUsdc
    ? { value: UNITS.smallestUsdc, kind: 'usdc', prefix: '< ' }
    : { value: cost, kind: 'usdc' };
}
