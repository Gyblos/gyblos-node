import Link from 'next/link';
import type { ReactNode } from 'react';

import { cx } from './cx';

const VARIANTS = {
  muted: 'text-sm text-muted underline-offset-2 hover:text-ink hover:underline',
  address:
    'underline decoration-line underline-offset-2 hover:text-ink hover:decoration-current',
  quiet: 'hover:text-ink hover:underline',
} as const;

export function TextLink({
  variant = 'muted',
  className,
  href,
  title,
  children,
}: {
  variant?: keyof typeof VARIANTS;
  className?: string;
  href: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      title={title}
      className={cx(VARIANTS[variant], className)}
    >
      {children}
    </Link>
  );
}
