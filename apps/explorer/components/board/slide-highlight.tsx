'use client';

import { useLayoutEffect, useRef } from 'react';

import { cx } from './cx';

export const SLIDE_TRACK = 'group/slide relative';

export function SlideHighlight({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const thumb = ref.current;
    const track = thumb?.parentElement;
    if (!thumb || !track) return;
    const place = () => {
      const active = track.querySelector<HTMLElement>('[data-active]');
      const shown = active !== null && active.offsetWidth > 0;
      thumb.style.opacity = shown ? '1' : '0';
      if (!shown) return;
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.height = `${active.offsetHeight}px`;
      thumb.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
      track.dataset.slide = '';
    };
    place();
    const frame = requestAnimationFrame(() => {
      thumb.dataset.ready = '';
    });
    const sizes = new ResizeObserver(place);
    sizes.observe(track);
    const changes = new MutationObserver(place);
    changes.observe(track, {
      attributes: true,
      attributeFilter: ['data-active'],
      subtree: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
    };
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden
      className={cx(
        'pointer-events-none absolute top-0 left-0 rounded-md bg-raised opacity-0 data-ready:transition-[transform,width,height,opacity] data-ready:duration-220 data-ready:ease-data',
        className,
      )}
    />
  );
}
