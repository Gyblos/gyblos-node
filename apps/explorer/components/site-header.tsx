import { Search } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { LiveRefresh } from './live-refresh';
import { NavLinks } from './nav-links';
import { NetworkSelect } from './network-select';

export function SiteHeader({ crumb }: { crumb?: ReactNode }) {
  return (
    <header className="border-b border-line">
      <div className="flex flex-wrap items-center justify-between gap-3 py-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <Link href="/" className="flex items-baseline gap-3">
            <span className="text-title-2-medium tracking-tight">gyblos</span>
            <span className="text-muted">Explorer</span>
          </Link>
          {crumb ? (
            <>
              <span aria-hidden className="text-dim">
                /
              </span>
              <span
                aria-current="page"
                className="font-mono text-sm text-muted"
              >
                {crumb}
              </span>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <LiveRefresh updatedAt={Date.now()} />
          <NetworkSelect />
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 pb-2">
        <nav aria-label="Explorer" className="min-w-0">
          <NavLinks />
        </nav>
        <Link
          href="/search"
          aria-label="Search Explorer"
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-dim transition-colors hover:bg-raised hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-signal"
        >
          <Search aria-hidden size={15} />
        </Link>
      </div>
    </header>
  );
}
