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
  start: string | undefined,
  pages: number,
  visit: VisitPage<T>,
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
): Promise<{ complete: boolean }> {
  const first = await readPass(read, undefined, 1, visit);
  if (first.next === null) return { complete: true };
  if (!NODE_CURSOR.test(first.next)) {
    const rest = await readPass(read, first.next, maxPages - 1, visit);
    return { complete: rest.next === null };
  }
  const start = randomStart(random);
  const tail = await readPass(
    read,
    first.next > start ? first.next : start,
    maxPages,
    visit,
  );
  if (tail.next !== null) return { complete: false };
  if (first.next >= start) return { complete: true };
  const head = await readPass(
    read,
    first.next,
    maxPages - tail.used,
    visit,
    start,
  );
  return { complete: head.next === null };
}
