import type { ButtonHTMLAttributes, Ref } from 'react';

import { cx } from './cx';

export const CONTROL_BUTTON =
  'inline-flex h-8 items-center gap-1.5 rounded-md border border-edge px-2.5 text-sm whitespace-nowrap text-ink outline-none transition-colors duration-150 hover:border-dim focus-visible:ring-2 focus-visible:ring-signal';

const VARIANTS = {
  control: CONTROL_BUTTON,
  icon: 'inline-grid size-8 shrink-0 place-items-center rounded-sm text-dim outline-none transition-colors duration-150 hover:bg-raised hover:text-ink focus-visible:ring-2 focus-visible:ring-signal pointer-fine:size-6',
  text: 'inline-flex h-8 items-center rounded-md px-1 text-xs text-muted outline-none transition-colors duration-150 hover:text-ink focus-visible:ring-2 focus-visible:ring-signal pointer-fine:h-6',
} as const;

export function Button({
  variant,
  className,
  ref,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant: keyof typeof VARIANTS;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      ref={ref}
      className={cx(VARIANTS[variant], className)}
      {...props}
    />
  );
}
