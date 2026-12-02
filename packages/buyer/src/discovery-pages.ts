import {
  BUYER_DISCOVERY,
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
} from './constants';
import { BuyerSelectionError } from './selection-config';

export interface IndexPage<T> {
  sellers: T[];
  next: string | null;
}
type ReadPage<T> = (cursor: string | undefined) => Promise<IndexPage<T>>;
type VisitPage<T> = (entries: T[]) => Promise<void>;
type Listed = { catalog: { nodeId: string } };

async function readPass<T extends Listed>(
  read: ReadPage<T>,
  visit: VisitPage<T>,
  start: string | undefined,
  pages: number,
  until?: string,
) {
  const cursors = new Set<string>(start === undefined ? [] : [start]);
  let cursor = start;
  for (let used = 1; used <= pages; used++) {
    const page = await read(cursor);
    await visit(
      until === undefined
        ? page.sellers
        : page.sellers.filter((entry) => entry.catalog.nodeId <= until),
    );
    if (page.next === null || (until !== undefined && page.next >= until))
      return { used, next: null };
    if (cursors.has(page.next))
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.DISCOVERY_LIMIT);
    cursors.add(page.next);
    cursor = page.next;
  }
  return { used: pages, next: cursor ?? null };
}

const { radix, digits, nodeIdDigits } = BUYER_DISCOVERY.wrapStart;
const NODE_CURSOR = new RegExp(`^[0-9a-f]{${nodeIdDigits}}$`);
const randomStart = (random: () => number) =>
  Math.floor(random() * BUYER_SELECTION.randomRange)
    .toString(radix)
    .padStart(digits, '0')
    .padEnd(nodeIdDigits, '0');

export async function readIndexPages<T extends Listed>(
  read: ReadPage<T>,
  maxPages: number,
  random: () => number,
  visit: VisitPage<T>,
) {
  const first = await readPass(read, visit, undefined, 1);
  if (first.next === null) return;
  if (!NODE_CURSOR.test(first.next)) {
    await readPass(read, visit, first.next, maxPages - 1);
    return;
  }
  const start = randomStart(random);
  const tail = await readPass(
    read,
    visit,
    first.next > start ? first.next : start,
    maxPages,
  );
  if (tail.next === null) {
    if (first.next < start)
      await readPass(read, visit, first.next, maxPages - tail.used, start);
  }
}
