import {
  TONE_CLASS,
  WHOLE_PERCENT,
  type ChartPoint,
  type Tone,
} from './constants';
import { cx } from './cx';

const MOST_BARS = 30;
const NARROW_FROM = 24;
const LEAST_PERCENT = 6;

const mean = (values: readonly (number | null)[]) =>
  values.reduce<number>((sum, value) => sum + (value ?? 0), 0) / values.length;

function grouped(points: readonly ChartPoint[]) {
  const size = Math.max(1, Math.ceil(points.length / MOST_BARS));
  return Array.from({ length: Math.ceil(points.length / size) }, (_, index) => {
    const group = points.slice(index * size, (index + 1) * size);
    return (group[0]?.values ?? []).map((_value, series) =>
      mean(group.map((point) => point.values[series] ?? null)),
    );
  });
}

export function BarSpark({
  points,
  tones,
}: {
  points: readonly ChartPoint[];
  tones: readonly Tone[];
}) {
  const bars = grouped(points);
  const top = Math.max(
    Number.MIN_VALUE,
    ...bars.map((values) => values.reduce((sum, value) => sum + value, 0)),
  );
  return (
    <span aria-hidden className="flex h-[22px] items-end gap-px">
      {bars.map((values, index) => (
        <i
          key={index}
          className={cx(
            'flex h-full flex-col-reverse',
            bars.length >= NARROW_FROM ? 'w-0.5' : 'w-[3px]',
          )}
        >
          {values.map((value, series) =>
            value > 0 ? (
              <b
                key={series}
                className={TONE_CLASS[tones[series] ?? 'chart']}
                style={{
                  height: `${Math.max((value / top) * WHOLE_PERCENT, LEAST_PERCENT)}%`,
                }}
              />
            ) : null,
          )}
        </i>
      ))}
    </span>
  );
}
