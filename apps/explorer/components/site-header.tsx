import Link from 'next/link';
import type { ReactNode } from 'react';

import { BrandMark } from './brand-mark';
import { LiveRefresh } from './live-refresh';
import { NavLinks, NavMenu } from './nav-links';
import { NetworkSelect } from './network-select';

export function SiteHeader({ crumb }: { crumb?: ReactNode }) {
  return (
    <header className="relative border-b border-line">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 py-2 md:gap-x-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <Link
            href="/"
            aria-label="gyblos explorer home"
            className="flex items-center gap-3 max-[22rem]:hidden"
          >
            <BrandMark className="size-[22px] text-ink" />
          </Link>
          {crumb ? (
            <>
              <span aria-hidden className="text-dim max-[22rem]:hidden">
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
        <nav
          aria-label="Explorer"
          className="hidden min-w-0 md:flex md:flex-1 md:justify-center lg:absolute lg:top-1/2 lg:left-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2"
        >
          <NavLinks />
        </nav>
        <div className="ms-auto flex items-center gap-x-3">
          <LiveRefresh updatedAt={Date.now()} />
          <NetworkSelect />
          <nav aria-label="Pages" className="md:hidden">
            <NavMenu />
          </nav>
        </div>
      </div>
    </header>
  );
}
