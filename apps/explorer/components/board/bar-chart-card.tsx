'use client';

import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

import {
  axisLabels,
  axisText,
  emptyChartText,
  highestValue,
  peakBar,
  scaleTop,
  tickSteps,
} from './bar-scale';
import {
  CHART_SCALE,
  MOTION,
  TONE_CLASS,
  WHOLE_PERCENT,
  type ChartPoint,
  type FlowKind,
  type Tone,
} from './constants';
import { cx } from './cx';
import { FACT_VALUE, ToneDot } from './figure-strip';
import { figureText } from './figure-text';
import { SURFACE } from './styles';

const LEAST_PERCENT = 1.5;
const TIP_OVERHANG = { left: 8, right: 36 } as const;

export interface ChartSeries {
  tone: Tone;
  name?: string;
}

export function BarChartCard({
  label,
  value,
  note,
  legend,
  children,
  className,
}: {
  label?: ReactNode;
  value?: ReactNode;
  note?: string;
  legend?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-surface=""
      className={cx(
        SURFACE.panel,
        'grow px-3.5 pt-4 pb-3.5 md:px-4 md:pt-[18px] lg:px-5 lg:pt-5 lg:pb-4',
        className,
      )}
    >
      {label || note || legend ? (
        <div className="mb-5 flex min-h-5 items-start justify-between gap-2">
          <div className="min-w-0">
            {label ? <div className="text-muted">{label}</div> : null}
            {value ? <div className={FACT_VALUE}>{value}</div> : null}
            {note ? <div className="truncate text-dim">{note}</div> : null}
          </div>
          {legend}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function Column({
  point,
  series,
  top,
  peak,
  open,
  active,
  kind,
  index,
}: {
  point: ChartPoint;
  series: readonly ChartSeries[];
  top: number;
  peak: readonly [number, number] | null;
  open: boolean;
  active: boolean;
  kind: FlowKind;
  index: number;
}) {
  const bars = point.values.flatMap((value, at) =>
    value !== null && value > 0 ? [{ value, at }] : [],
  );
  const unknown = point.values.every((value) => value === null);
  if (!bars.length)
    return (
      <span
        className={cx(
          'h-0.5 opacity-45',
          unknown
            ? 'w-[min(18px,100%-2px)] bg-[repeating-linear-gradient(90deg,currentColor_0_2px,transparent_2px_4px)] text-dim'
            : 'w-[min(18px,36%)] rounded-[1px] bg-dim',
        )}
      />
    );
  return bars.map(({ value, at }) => (
    <span
      key={at}
      className={cx(
        'relative w-[min(18px,36%)] animate-[bar-grow_360ms_var(--ease-data)_backwards] rounded-t-[3px] transition-[height,background-color,opacity] duration-320 ease-data',
        TONE_CLASS[series[at]?.tone ?? 'chart'],
        open && !active && 'opacity-40',
      )}
      style={{
        height: `${Math.max((value / top) * WHOLE_PERCENT, LEAST_PERCENT)}%`,
        animationDelay: `${index * MOTION.staggerMs}ms`,
      }}
    >
      {peak?.[0] === index && peak[1] === at ? (
        <em
          className={cx(
            'absolute bottom-[calc(100%+3px)] left-1/2 -translate-x-1/2 text-xs font-medium whitespace-nowrap text-ink not-italic transition-opacity duration-120',
            open && 'opacity-0',
          )}
        >
          {axisText(value, kind)}
        </em>
      ) : null}
    </span>
  ));
}

function Readout({
  point,
  series,
  kind,
}: {
  point: ChartPoint;
  series: readonly ChartSeries[];
  kind: FlowKind;
}) {
  return (
    <>
      <b className="block font-medium">{point.label}</b>
      {point.values.map((value, at) => (
        <span key={at} className="flex items-center gap-1.5">
          {series[at]?.name ? <ToneDot tone={series[at].tone} /> : null}
          {figureText(value, kind)}
          {series[at]?.name ? ` ${series[at].name}` : ''}
        </span>
      ))}
      {point.note ? <span className="block">{point.note}</span> : null}
    </>
  );
}

function useReadout(points: readonly ChartPoint[]) {
  const [tip, setTip] = useState({ index: 0, open: false });
  const plotRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  const last = Math.max(0, points.length - 1);
  const index = Math.min(tip.index, last);
  const open = tip.open && points.length > 0;

  useLayoutEffect(() => {
    const element = tipRef.current;
    const plot = plotRef.current;
    const column = plot?.querySelector<HTMLElement>(`[data-column="${index}"]`);
    if (!element || !plot || !column || !open) {
      shown.current = false;
      return;
    }
    const width = element.offsetWidth;
    const center = column.offsetLeft + column.offsetWidth / 2;
    const left = Math.max(
      -TIP_OVERHANG.left,
      Math.min(
        plot.offsetWidth - width + TIP_OVERHANG.right,
        center - width / 2,
      ),
    );
    element.style.transitionProperty = shown.current
      ? 'transform, opacity'
      : 'opacity';
    element.style.transform = `translateX(${left}px)`;
    shown.current = true;
  }, [index, open, points]);

  const show = (next: number) => setTip({ index: next, open: true });
  const hide = () => setTip((current) => ({ ...current, open: false }));
  const onKeyDown = (event: KeyboardEvent) => {
    const next = {
      ArrowLeft: Math.max(0, index - 1),
      ArrowRight: Math.min(last, index + 1),
      Home: 0,
      End: last,
    }[event.key];
    if (event.key === 'Escape') hide();
    if (next === undefined) return;
    event.preventDefault();
    show(next);
  };
  return {
    index,
    open,
    plotRef,
    tipRef,
    show,
    plotProps: {
      onFocus: (event: FocusEvent) => {
        if (event.currentTarget.matches(':focus-visible')) show(last);
      },
      onBlur: hide,
      onKeyDown,
      onPointerLeave: (event: PointerEvent) => {
        if (event.pointerType === 'mouse') hide();
      },
    },
  };
}

function Grid({ top, labels }: { top: number; labels: readonly string[] }) {
  return CHART_SCALE.gridLines.map((share, at) => (
    <span
      key={share}
      aria-hidden
      className={cx(
        'absolute inset-x-0 h-px',
        share ? 'bg-line' : 'bg-edge',
        !top && share && 'opacity-0',
      )}
      style={{ top: `${(1 - share) * WHOLE_PERCENT}%` }}
    >
      <i className="absolute -top-2 left-full ml-1.5 text-xs whitespace-nowrap text-dim not-italic md:ml-2.5">
        {labels[at]}
      </i>
    </span>
  ));
}

function AxisRoom({ label }: { label: string }) {
  return (
    <span
      aria-hidden
      className="invisible ml-1.5 h-0 min-w-[30px] text-xs whitespace-nowrap md:ml-2.5 md:min-w-[34px]"
    >
      {label}
    </span>
  );
}

function Ticks({
  points,
  steps,
  edges,
}: {
  points: readonly ChartPoint[];
  steps: { wide: number; phone: number };
  edges: readonly string[] | undefined;
}) {
  const texts = edges ?? points.map(({ tick }) => tick);
  const last = texts.length - (edges?.at(-1) === '' ? 2 : 1);
  return (
    <div aria-hidden className="mt-[7px] flex text-xs text-dim">
      {texts.map((text, at) => {
        const back = last - at;
        return (
          <span
            key={at}
            className={cx(
              'flex w-0 justify-center whitespace-nowrap',
              at < points.length && 'flex-1',
              edges && at < points.length && '-translate-x-1/2',
              back % steps.phone && 'max-md:invisible',
            )}
          >
            {back % steps.wide ? '' : text}
          </span>
        );
      })}
    </div>
  );
}

const plotHeight = (
  height: number,
): CSSProperties & Record<'--plot-height', string> => ({
  '--plot-height': `${height}px`,
});

export function BarChart({
  label,
  points,
  series,
  kind,
  height,
  ticks = tickSteps(points.length),
  edges,
  empty = emptyChartText(points),
}: {
  label: string;
  points: readonly ChartPoint[];
  series: readonly ChartSeries[];
  kind: FlowKind;
  height: number;
  ticks?: { wide: number; phone: number };
  edges?: readonly string[];
  empty?: string;
}) {
  const { index, open, plotRef, tipRef, show, plotProps } = useReadout(points);
  const top = scaleTop(highestValue(points));
  const axis = axisLabels(top, kind);
  const peak = peakBar(points);
  const point = points[index];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto]">
      <div
        ref={plotRef}
        role="group"
        aria-label={`${label}, use the arrow keys to read each bar`}
        tabIndex={0}
        {...plotProps}
        className="relative flex h-30 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-signal md:h-(--plot-height)"
        style={plotHeight(height)}
      >
        <Grid top={top} labels={axis.labels} />
        {points.map((each, at) => (
          <span
            key={at}
            aria-hidden
            data-column={at}
            onPointerEnter={() => show(at)}
            className={cx(
              'relative z-1 flex min-w-0 flex-1 items-end justify-center gap-0.5 rounded-t-sm transition-colors duration-120',
              open && at === index && 'bg-ink/5',
            )}
          >
            <Column
              point={each}
              series={series}
              top={top}
              peak={peak}
              open={open}
              active={at === index}
              kind={kind}
              index={at}
            />
          </span>
        ))}
        {top ? null : (
          <p className="pointer-events-none absolute inset-0 grid place-items-center text-dim">
            {empty}
          </p>
        )}
        <div
          ref={tipRef}
          aria-live="polite"
          className={cx(
            'pointer-events-none absolute bottom-[calc(100%+6px)] left-0 z-5 rounded-md bg-ink px-2.5 py-[7px] text-xs leading-[18px] whitespace-nowrap text-bg duration-160 ease-data',
            open ? 'visible opacity-100' : 'invisible opacity-0',
          )}
        >
          {point ? <Readout point={point} series={series} kind={kind} /> : null}
        </div>
      </div>
      <AxisRoom label={axis.longest} />
      <Ticks points={points} steps={ticks} edges={edges} />
    </div>
  );
}
