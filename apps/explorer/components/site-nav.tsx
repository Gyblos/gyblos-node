'use client';

import {
  Activity,
  ArrowRightLeft,
  Bot,
  Boxes,
  ChartNoAxesColumn,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { PAGE_LINKS, PAGES } from '../lib/constants';
import { isCurrentPage } from '../lib/layout';
import { cx } from './board/cx';
import { SLIDE_TRACK, SlideHighlight } from './board/slide-highlight';

const ICONS = {
  [PAGES.network]: Activity,
  [PAGES.sellers]: Bot,
  [PAGES.models]: Boxes,
  [PAGES.transactions]: ArrowRightLeft,
  [PAGES.stats]: ChartNoAxesColumn,
} as const;

function linkState(pathname: string, href: string) {
  const current = isCurrentPage(pathname, href);
  return {
    'aria-current':
      pathname === href
        ? ('page' as const)
        : current
          ? ('true' as const)
          : undefined,
    'data-active': current ? '' : undefined,
  };
}

export function SiteNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Explorer" className="max-md:hidden">
      <ul className={cx(SLIDE_TRACK, 'flex gap-0.5')}>
        <SlideHighlight />
        {PAGE_LINKS.map(({ href, label }) => {
          const Icon = ICONS[href];
          return (
            <li key={href}>
              <Link
                href={href}
                {...linkState(pathname, href)}
                className="relative z-1 flex h-8 items-center gap-1.5 rounded-md px-2.5 text-muted transition-colors duration-150 hover:text-ink data-active:bg-raised data-active:text-ink group-data-slide/slide:data-active:bg-transparent max-lg:px-2"
              >
                <Icon aria-hidden className="size-[15px] max-lg:hidden" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function TabBar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Pages"
      className="sticky bottom-0 z-20 border-t border-line bg-bg/92 px-1 pt-[3px] pb-[max(5px,env(safe-area-inset-bottom))] backdrop-blur-lg md:hidden"
    >
      <ul className="grid grid-cols-5">
        {PAGE_LINKS.map(({ href, label }) => {
          const Icon = ICONS[href];
          return (
            <li key={href}>
              <Link
                href={href}
                {...linkState(pathname, href)}
                className="group grid min-h-11 content-center justify-items-center gap-0.5 text-[11px] leading-[14px] text-dim transition-colors duration-150 data-active:text-ink"
              >
                <Icon
                  aria-hidden
                  className="size-5 group-data-active:text-signal-ink"
                />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
