import type { ReactNode } from 'react';

import { cx } from './board/cx';

const TONES = {
  neutral: 'bg-raised text-muted',
  deposit: 'bg-signal-soft text-signal-ink',
  payout: 'bg-money-soft text-money',
} as const;
export type MarkTone = keyof typeof TONES;

export function MarkTile({
  icon,
  tone = 'neutral',
  size = 'sm',
}: {
  icon: ReactNode;
  tone?: MarkTone;
  size?: 'sm' | 'lg';
}) {
  return (
    <span
      className={cx(
        'grid shrink-0 place-items-center rounded-[22%]',
        size === 'lg' ? 'size-12 [&>svg]:size-5' : 'size-6 [&>svg]:size-3.5',
        TONES[tone],
      )}
    >
      {icon}
    </span>
  );
}
