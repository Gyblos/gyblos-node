import { cx } from './board/cx';
import { Icon, type Drawing } from './board/icon';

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
  icon: Drawing;
  tone?: MarkTone;
  size?: 'sm' | 'lg';
}) {
  return (
    <span
      className={cx(
        'grid shrink-0 place-items-center rounded-[22%]',
        size === 'lg' ? 'size-12' : 'size-6',
        TONES[tone],
      )}
    >
      <Icon icon={icon} className={size === 'lg' ? 'size-5' : 'size-3.5'} />
    </span>
  );
}
