import type { ReactNode } from 'react';

import { cx } from './board/cx';

export const CREDITS_DETAIL = ', credits';

export function WithCredits({
  accepted,
  title = 'Accepts Gyblos credits',
  shorten = false,
  children,
}: {
  accepted: boolean | undefined;
  title?: string;
  shorten?: boolean;
  children: ReactNode;
}) {
  if (!accepted) return children;
  return (
    <span
      className={cx(
        'inline-flex items-center gap-2 align-top',
        shorten && 'max-lg:max-w-48 [&>:first-child]:min-w-0',
      )}
    >
      {children}
      <span
        title={title}
        className="shrink-0 rounded-sm bg-raised px-1.5 text-xs text-muted"
      >
        Credits
      </span>
    </span>
  );
}
