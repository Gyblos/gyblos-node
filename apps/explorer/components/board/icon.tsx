import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { ReactNode } from 'react';

import { cx } from './cx';

export type Drawing = IconSvgElement;

const STROKE = 1.75;
const TEXT_SIZE = 'size-[15px] shrink-0';

export function Icon({
  icon,
  label,
  className = TEXT_SIZE,
}: {
  icon: Drawing;
  label?: string;
  className?: string;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      strokeWidth={STROKE}
      className={className}
      {...(label
        ? { role: 'img', 'aria-label': label }
        : { 'aria-hidden': true })}
    />
  );
}

export function IconLabel({
  icon,
  children,
  iconClass,
}: {
  icon: Drawing;
  children: ReactNode;
  iconClass?: string;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon icon={icon} className={cx(TEXT_SIZE, iconClass)} />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
