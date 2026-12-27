import { CHART_SCALE, type FlowKind } from './constants';

const LOCALE = 'en-US';
const HEADROOM = 1.02;
const AXIS_DIGITS = 3;
const WIDE_TICKS = 7;
const PHONE_TICKS = 4;

export function scaleTop(value: number): number {
  if (value <= 0) return 0;
  const power = CHART_SCALE.base ** Math.floor(Math.log10(value));
  const top = CHART_SCALE.steps
    .map((step) => Number((step * power).toPrecision(AXIS_DIGITS)))
    .find((step) => step >= value * HEADROOM && (value < 1 || step % 2 === 0));
  return top ?? value;
}

export function axisText(value: number, kind: FlowKind): string {
  if (value === 0) return '0';
  const money = kind === 'usdc' || kind === 'price';
  const text = new Intl.NumberFormat(LOCALE, {
    maximumSignificantDigits: AXIS_DIGITS,
    notation: money || kind === 'average' ? 'standard' : 'compact',
  }).format(value);
  return money ? `$${text}` : text;
}

export function axisLabels(top: number, kind: FlowKind) {
  const labels = CHART_SCALE.gridLines.map((share) =>
    axisText(top * share, kind),
  );
  const longest = labels.reduce((long, label) =>
    label.length > long.length ? label : long,
  );
  return { labels, longest };
}

interface Measured {
  values: readonly (number | null)[];
}

export const highestValue = (points: readonly Measured[]) =>
  Math.max(
    0,
    ...points.flatMap((point) => point.values.map((value) => value ?? 0)),
  );

export const emptyChartText = (points: readonly Measured[]) =>
  points.some((point) => point.values.some((value) => value !== null))
    ? 'No activity recorded in this range'
    : 'No observations in this range';

export function peakBar(
  points: readonly Measured[],
): readonly [number, number] | null {
  const top = highestValue(points);
  const at = points.flatMap((point, index) =>
    point.values.flatMap((value, series) =>
      top > 0 && value === top ? [[index, series] as const] : [],
    ),
  );
  return at.length === 1 ? at[0]! : null;
}

export function tickSteps(points: number) {
  const wide = Math.max(1, Math.ceil(points / WIDE_TICKS));
  return { wide, phone: points > PHONE_TICKS ? wide * 2 : wide };
}
