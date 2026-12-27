import Link from 'next/link';
import type { ReactNode } from 'react';

import { cx } from './cx';

const VARIANTS = {
  plain:
    'underline decoration-transparent underline-offset-3 transition-colors duration-150 hover:decoration-current',
  quiet: 'transition-colors duration-150 hover:text-ink',
} as const;

export function TextLink({
  variant = 'plain',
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
