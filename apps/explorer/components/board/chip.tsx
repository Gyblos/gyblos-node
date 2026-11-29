import type { ReactNode } from 'react';

import {
  Chip as BoardChip,
  type ChipColor,
  type ChipProps,
} from '../../boardui/components/base/badges/chip';
import { cx } from './cx';

export type { ChipColor };

export function Chip({
  color = 'neutral',
  variant = 'caption',
  mono = true,
  className,
  children,
}: {
  color?: ChipColor;
  variant?: ChipProps['variant'];
  mono?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <BoardChip
      variant={variant}
      color={color}
      className={cx(mono && 'font-mono', className)}
    >
      {children}
    </BoardChip>
  );
}
