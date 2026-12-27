'use client';

import { useState } from 'react';

import { TYPED_COST } from '../lib/constants';
import { costFigure, pricesDiffer } from '../lib/figures';
import { Flow } from './board/animated-number';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { SURFACE } from './board/styles';
import { CostIcon } from './icons';

const FIELDS = [
  { side: 'input', label: 'tokens in' },
  { side: 'output', label: 'tokens out' },
] as const;

export function CostCalculator({
  prices,
  free,
}: {
  prices: readonly { input: number; output: number }[];
  free: boolean;
}) {
  const [typed, setTyped] = useState<{ input: string; output: string }>(
    TYPED_COST,
  );
  return (
    <div
      data-surface=""
      className={cx(
        SURFACE.panel,
        'mt-3 flex min-h-14 flex-wrap items-center gap-x-5 gap-y-2.5 px-3.5 py-3 text-muted md:px-5 lg:mt-4',
      )}
    >
      <Icon icon={CostIcon} className="size-[15px] shrink-0 max-md:hidden" />
      {FIELDS.map(({ side, label }) => (
        <label key={side} className="inline-flex items-center gap-2">
          <input
            inputMode="numeric"
            autoComplete="off"
            maxLength={12}
            value={typed[side]}
            onChange={(event) =>
              setTyped({ ...typed, [side]: event.target.value })
            }
            className="h-9 w-21 rounded-md bg-raised px-2.5 text-right text-[16px] text-ink tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-signal md:w-22 pointer-fine:h-8 pointer-fine:text-sm"
          />
          {label}
        </label>
      ))}
      <output className="inline-flex items-baseline gap-2">
        {pricesDiffer(prices) ? 'cost from' : 'cost'}
        <b className="text-base font-medium text-ink">
          <Flow figure={costFigure(prices, typed.input, typed.output)} />
        </b>
        {free ? <span className="text-free-ink">or free</span> : null}
      </output>
    </div>
  );
}
