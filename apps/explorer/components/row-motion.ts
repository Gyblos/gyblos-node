import { MOTION } from './board/constants';

const MOVE_MS = 260;
const ENTER_MS = 200;
const ROW_STAGGER_MS = 14;
const MAX_STAGGERED = 14;
const FARTHEST_PX = 240;
const RISE = [
  { opacity: 0, transform: 'translateY(6px)' },
  { opacity: 1, transform: 'none' },
];

export type Offsets = ReadonlyMap<string, number>;

const rows = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-key]')].filter(
    (row) => row.offsetParent !== null,
  );
const top = (element: HTMLElement) =>
  element.getBoundingClientRect().top + window.scrollY;

export const rowOffsets = (root: HTMLElement): Offsets =>
  new Map(rows(root).map((row) => [row.dataset.key ?? '', top(row)]));

export function moveRows(root: HTMLElement, before: Offsets) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const moves = rows(root).map((row) => ({
    row,
    distance: (before.get(row.dataset.key ?? '') ?? Infinity) - top(row),
  }));
  let entered = 0;
  for (const { row, distance } of moves) {
    if (Math.abs(distance) < 1) continue;
    if (Math.abs(distance) <= FARTHEST_PX)
      row.animate(
        [{ transform: `translateY(${distance}px)` }, { transform: 'none' }],
        { duration: MOVE_MS, easing: MOTION.easing },
      );
    else
      row.animate(RISE, {
        duration: ENTER_MS,
        easing: MOTION.easing,
        fill: 'backwards',
        delay: Math.min(entered++, MAX_STAGGERED) * ROW_STAGGER_MS,
      });
  }
}
