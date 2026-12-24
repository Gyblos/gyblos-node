import type { ReactNode } from 'react';

import { Flow } from './animated-number';
import { TONE_CLASS, type SidesFigure, type Tone } from './constants';
import { cx } from './cx';
import { IconLabel, type Drawing } from './icon';

const COLUMNS: Record<number, string> = {
  4: 'grid-cols-2 md:grid-cols-4',
  5: 'grid-cols-2 max-lg:[&>:last-child]:col-span-2 md:grid-cols-3 lg:grid-cols-5',
  6: 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-6',
  7: 'grid-cols-2 max-xl:[&>:last-child]:col-span-2 md:grid-cols-4 xl:grid-cols-7',
};

export function ToneDot({ tone }: { tone: Tone }) {
  return (
    <i
      aria-hidden
      className={cx(
        'inline-block size-[7px] shrink-0 rounded-[2px]',
        TONE_CLASS[tone],
      )}
    />
  );
}

const SIDES = [
  { side: 'paid', label: 'Paid', tone: 'chart' },
  { side: 'free', label: 'Free', tone: 'free' },
] as const;

export function SideLegend() {
  return (
    <span className="inline-flex gap-3 text-xs text-muted">
      {SIDES.map(({ label, tone }) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <ToneDot tone={tone} />
          {label}
        </span>
      ))}
    </span>
  );
}

export function CardNote({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-xs text-muted">{children}</span>;
}

export function Sides({ value }: { value: SidesFigure | null }) {
  if (!value) return <Flow figure={null} />;
  if ('single' in value) return <Flow figure={value.single} />;
  return (
    <span
      data-sides=""
      className="inline-flex min-h-[1lh] gap-x-2 align-top md:gap-x-3"
    >
      {SIDES.map(({ side, label, tone }) =>
        value[side] ? (
          <span
            key={side}
            title={label}
            className="inline-flex h-[1lh] items-center gap-1.5"
          >
            <ToneDot tone={tone} />
            <span className="sr-only">{label}</span>
            <Flow figure={value[side]} />
          </span>
        ) : null,
      )}
    </span>
  );
}

export const FACT_PAD =
  'px-3.5 pt-3 pb-[13px] md:px-4 md:pt-3.5 md:pb-[15px] lg:px-5 lg:pt-4 lg:pb-[17px]';
export const FACT_VALUE =
  'text-lg font-medium tracking-[-0.02em] whitespace-nowrap *:data-sides:flex-wrap md:text-xl';

export interface StripItem {
  icon?: Drawing;
  label: string;
  value: ReactNode;
  note?: ReactNode;
}

export function FigureStrip({ items }: { items: readonly StripItem[] }) {
  return (
    <dl
      data-surface=""
      className={cx(
        'grid gap-px overflow-hidden rounded-lg bg-line',
        COLUMNS[items.length] ?? COLUMNS[4],
      )}
    >
      {items.map(({ icon, label, value, note }) => (
        <div key={label} className={cx('min-w-0 bg-panel', FACT_PAD)}>
          <dt className="text-muted">
            <IconLabel icon={icon} iconClass="max-lg:hidden" truncate>
              {label}
            </IconLabel>
          </dt>
          <dd className={FACT_VALUE}>
            {value}
            {note ? (
              <small className="ml-1.5 text-xs font-normal tracking-normal text-dim md:text-sm">
                {note}
              </small>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
