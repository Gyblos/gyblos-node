import type { ButtonHTMLAttributes, Ref } from 'react';

import { cx } from './cx';

const VARIANTS = {
  stepper:
    'grid size-8 pointer-fine:size-6 place-items-center rounded-md outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-signal disabled:cursor-not-allowed disabled:text-text-tertiary disabled:opacity-40',
  help: 'flex size-8 shrink-0 cursor-help items-center justify-center rounded-md text-dim transition-colors duration-150 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal pointer-fine:size-auto',
  control:
    'inline-flex h-8 items-center rounded-md border border-line px-3 text-sm text-ink outline-none transition-colors duration-150 hover:bg-raised focus-visible:ring-2 focus-visible:ring-signal motion-reduce:transition-none',
  header:
    'flex h-8 items-center rounded-md px-1.5 font-mono text-xs text-muted outline-none transition-colors duration-150 hover:bg-raised hover:text-ink focus-visible:ring-2 focus-visible:ring-signal motion-reduce:transition-none pointer-fine:h-6',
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
    <button ref={ref} className={cx(VARIANTS[variant], className)} {...props} />
  );
}
