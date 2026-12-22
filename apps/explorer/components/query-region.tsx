'use client';

import { useRouter } from 'next/navigation';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useTransition,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { moveRows, rowOffsets, type Offsets } from './row-motion';

const ScrollIntent = createContext<RefObject<string | null> | null>(null);

export function useInPlaceDestination() {
  return useContext(ScrollIntent);
}

const Navigate = createContext<((href: string) => void) | null>(null);

export function useQueryNavigation() {
  const navigate = useContext(Navigate);
  if (!navigate) throw new Error('Query controls require a query region.');
  return navigate;
}

export function QueryRegion({ children }: { children: ReactNode }) {
  const router = useRouter();
  const localDestination = useRef<string | null>(null);
  const destination = useInPlaceDestination() ?? localDestination;
  const root = useRef<HTMLDivElement>(null);
  const [pending, start] = useTransition();
  const offsets = useRef<Offsets | null>(null);
  useLayoutEffect(() => {
    const before = offsets.current;
    if (pending || !before || !root.current) return;
    offsets.current = null;
    moveRows(root.current, before);
  });
  const navigate = (href: string) => {
    if (root.current) offsets.current = rowOffsets(root.current);
    destination.current = new URL(href, location.href).href;
    start(() => router.push(href, { scroll: false }));
  };
  function openRow(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('tr[data-href]');
    const href = row?.dataset.href;
    const selecting = !getSelection()?.isCollapsed;
    if (!href || selecting || event.target.closest('a, button')) return;
    if (event.metaKey || event.ctrlKey) window.open(href, '_blank', 'noopener');
    else router.push(href);
  }
  function capture(event: MouseEvent<HTMLDivElement>) {
    if (
      event.button ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest<HTMLAnchorElement>('a[href]');
    if (
      !link ||
      !link.closest('[data-query-control]') ||
      link.closest('[data-query-region]') !== root.current
    )
      return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname)
      return;
    if (url.search === location.search && url.hash !== location.hash) return;
    event.preventDefault();
    if (url.search !== location.search)
      navigate(url.pathname + url.search + url.hash);
  }
  return (
    <ScrollIntent.Provider value={destination}>
      <Navigate.Provider value={navigate}>
        <div
          className="contents"
          data-query-region=""
          aria-busy={pending}
          ref={root}
          onClickCapture={capture}
          onClick={openRow}
        >
          {children}
        </div>
      </Navigate.Provider>
    </ScrollIntent.Provider>
  );
}
