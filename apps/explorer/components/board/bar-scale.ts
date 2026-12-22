import type { FlowKind } from './constants';

const LOCALE = 'en-US';
const STEPS = [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10, 12];
const HEADROOM = 1.02;
const AXIS_DIGITS = 3;
const WIDE_TICKS = 7;
const PHONE_TICKS = 4;

export function scaleTop(value: number): number {
  if (value <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  const top = STEPS.map((step) =>
    Number((step * power).toPrecision(AXIS_DIGITS)),
  ).find(
    (step) => step >= value * HEADROOM && (value < 1 || step % 2 === 0),
  );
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

interface Measured {
  values: readonly (number | null)[];
}

export function peakBar(
  points: readonly Measured[],
): readonly [number, number] | null {
  const top = Math.max(
    0,
    ...points.flatMap((point) => point.values.map((value) => value ?? 0)),
  );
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
