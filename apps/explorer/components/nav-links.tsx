'use client';

import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  Button as AriaButton,
  Menu as AriaMenu,
  MenuItem as AriaMenuItem,
  MenuTrigger as AriaMenuTrigger,
  Popover as AriaPopover,
  RouterProvider,
} from 'react-aria-components';

import {
  MENU_ITEM,
  MENU_ITEM_ACTIVE,
  MENU_ITEM_COMPACT,
  MENU_ITEM_INTERACTIVE,
  MENU_ITEMS_CONTAINER,
  MENU_POPOVER_COMPACT,
  MENU_POPOVER_SURFACE,
  MENU_POPOVER_WIDTH,
} from '../boardui/components/base/dropdown/menu-styles';
import { PAGE_LINKS } from '../lib/constants';
import { currentPage, isCurrentPage } from '../lib/layout';
import { cx } from './board/cx';

const ITEM =
  'block rounded-md px-3 py-1.5 transition-colors hover:bg-raised hover:text-ink';
const STACKED = 'flex min-h-8 items-center py-2';

function Items({
  pathname,
  onPick,
  stacked,
}: {
  pathname: string;
  onPick?: () => void;
  stacked: boolean;
}) {
  return (
    <ul
      className={cx(
        'text-sm whitespace-nowrap',
        stacked ? 'flex flex-col gap-0.5' : '-mx-3 flex flex-wrap gap-1',
      )}
    >
      {PAGE_LINKS.map((link) => {
        const current = isCurrentPage(pathname, link.href);
        return (
          <li key={link.href}>
            <Link
              href={link.href}
              onClick={onPick}
              aria-current={
                pathname === link.href ? 'page' : current ? 'true' : undefined
              }
              className={cx(
                ITEM,
                stacked && STACKED,
                current ? 'bg-raised text-ink' : 'text-muted',
              )}
            >
              {link.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function NavLinks() {
  const pathname = usePathname();
  const router = useRouter();
  const location = `${pathname}?${useSearchParams().toString()}`;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(location);
  if (seen !== location) {
    setSeen(location);
    setOpen(false);
  }
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 48em)');
    const close = () => setOpen(false);
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, []);
  const here = currentPage(pathname);
  return (
    <>
      <div className="hidden md:block">
        <Items pathname={pathname} stacked={false} />
      </div>
      <div className="md:hidden">
        <RouterProvider navigate={router.push}>
          <AriaMenuTrigger isOpen={open} onOpenChange={setOpen}>
            <AriaButton className="flex min-h-8 items-center gap-1.5 rounded-md bg-raised px-3 py-2 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-signal">
              <span>
                <span className="sr-only">Pages, current: </span>
                {here?.label ?? 'Pages'}
              </span>
              <ChevronDown
                aria-hidden
                className={cx(
                  'size-4 text-muted transition-transform',
                  open && 'rotate-180',
                )}
              />
            </AriaButton>
            <AriaPopover
              isNonModal
              offset={4}
              placement="bottom start"
              className={cx(
                MENU_POPOVER_SURFACE,
                MENU_POPOVER_COMPACT,
                MENU_POPOVER_WIDTH,
              )}
            >
              <AriaMenu aria-label="Pages" className={MENU_ITEMS_CONTAINER}>
                {PAGE_LINKS.map((link) => (
                  <AriaMenuItem
                    key={link.href}
                    href={link.href}
                    className={cx(
                      MENU_ITEM,
                      MENU_ITEM_COMPACT,
                      MENU_ITEM_INTERACTIVE,
                      isCurrentPage(pathname, link.href) && MENU_ITEM_ACTIVE,
                    )}
                  >
                    <span className="flex flex-col">
                      <span className="text-sm">{link.label}</span>
                      <span className="text-xs text-dim">
                        {link.description}
                      </span>
                    </span>
                  </AriaMenuItem>
                ))}
              </AriaMenu>
            </AriaPopover>
          </AriaMenuTrigger>
        </RouterProvider>
        <noscript>
          <Items pathname={pathname} stacked />
        </noscript>
      </div>
    </>
  );
}
