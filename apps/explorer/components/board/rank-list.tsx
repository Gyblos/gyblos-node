import Link from 'next/link';
import type { ReactNode } from 'react';

import { TONE_CLASS, WHOLE_PERCENT, type Tone } from './constants';
import { cx } from './cx';
import { SURFACE } from './styles';

const ROW = 'col-span-full grid grid-cols-subgrid';

export interface RankRow {
  key: string;
  href: string;
  mark: ReactNode;
  title: string;
  code?: boolean;
  bars: readonly { value: number; tone: Tone }[];
  value: ReactNode;
}

export function RankList({ rows }: { rows: readonly RankRow[] }) {
  const top = Math.max(
    Number.MIN_VALUE,
    ...rows.flatMap((row) => row.bars.map((bar) => bar.value)),
  );
  return (
    <ol
      data-surface=""
      className={cx(
        SURFACE.panel,
        'grid grow grid-cols-[38px_minmax(0,1.2fr)_minmax(0,1fr)_auto] content-start gap-x-3 py-2 md:grid-cols-[44px_minmax(0,130px)_minmax(0,1fr)_auto] lg:grid-cols-[44px_minmax(0,150px)_minmax(0,1fr)_auto]',
      )}
    >
      {rows.map((row) => (
        <li key={row.key} data-key={row.key} className={ROW}>
          <Link
            href={row.href}
            className={cx(
              ROW,
              'h-10 items-center px-3.5 transition-colors duration-120 hover:bg-ink/4 md:px-5',
            )}
          >
            {row.mark}
            <span
              className={cx('truncate', row.code && 'font-mono text-xs')}
              title={row.title}
            >
              {row.title}
            </span>
            <span aria-hidden className="grid gap-0.5">
              {row.bars.map((bar, index) =>
                bar.value > 0 ? (
                  <i
                    key={index}
                    className={cx(
                      'block h-[5px] min-w-[3px] animate-[bar-reach_360ms_var(--ease-data)_backwards] rounded-r-[2.5px] transition-[width] duration-320 ease-data',
                      TONE_CLASS[bar.tone],
                    )}
                    style={{ width: `${(bar.value / top) * WHOLE_PERCENT}%` }}
                  />
                ) : null,
              )}
            </span>
            <span className="min-w-11 text-right md:min-w-14">{row.value}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}
