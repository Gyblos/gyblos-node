import {
  INDEX_ERRORS,
  INDEX_ROUTES,
  NETWORK_DAY_STATES,
  NETWORK_HISTORY,
  UPTIME,
} from './constants';
import { indexFail } from './errors';
import {
  hourOf,
  slotBits,
  slotOf,
  type NetworkHistoryStorage,
  type NetworkHourRow,
} from './uptime';

const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);
const ratio = (part: number, whole: number) =>
  Math.round((part / whole) * UPTIME.ratioScale) / UPTIME.ratioScale;

export interface NetworkWindow {
  start: number;
  end: number;
  cuts: readonly number[];
}

const Q = NETWORK_HISTORY.windowQuery;
const INSTANT = /^(0|[1-9][0-9]*)$/;

function hourInstant(text: string | null): number | undefined {
  if (text === null || !INSTANT.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value % UPTIME.hourMs === 0
    ? value
    : undefined;
}

function windowSearch(window: NetworkWindow): string {
  const cuts = window.cuts.length
    ? [`${Q.cuts}=${window.cuts.join(Q.separator)}`]
    : [];
  return `?${[`${Q.start}=${window.start}`, `${Q.end}=${window.end}`, ...cuts].join('&')}`;
}

const windowFloor = (now: number) =>
  hourOf(now) + 1 - NETWORK_HISTORY.maxWindowDays * NETWORK_HISTORY.hoursPerDay;
const settledHour = (now: number) =>
  hourOf(now - NETWORK_HISTORY.settleSlots * UPTIME.slotMs);

export function parseNetworkHistoryQuery(
  url: string,
  now: number,
): NetworkWindow {
  const { search, searchParams: params } = new URL(url);
  const start = hourInstant(params.get(Q.start));
  const end = hourInstant(params.get(Q.end));
  const cutText = params.get(Q.cuts);
  const parsed = (cutText === null ? [] : cutText.split(Q.separator)).map(
    hourInstant,
  );
  const cuts = parsed.filter((cut): cut is number => cut !== undefined);
  if (start === undefined || end === undefined || cuts.length !== parsed.length)
    indexFail(INDEX_ERRORS.INVALID_QUERY);
  const window = { start, end, cuts };
  const points = [start, ...cuts, end];
  const ordered = points.every(
    (point, index) => index === 0 || point > points[index - 1]!,
  );
  if (
    search !== windowSearch(window) ||
    !ordered ||
    end - UPTIME.hourMs >= now ||
    start < windowFloor(now) * UPTIME.hourMs ||
    cuts.length >= NETWORK_HISTORY.maxBuckets
  )
    indexFail(INDEX_ERRORS.INVALID_QUERY);
  return window;
}

export const networkHistoryKey = (origin: string, window: NetworkWindow) =>
  `${origin}${INDEX_ROUTES.NETWORK_HISTORY}${windowSearch(window)}`;

async function summarizeHours(
  storage: NetworkHistoryStorage,
  sinceHour: number,
  untilHour: number,
): Promise<NetworkHourRow[]> {
  const [online, alive] = await Promise.all([
    storage.onlineSlots(sinceHour, untilHour),
    storage.aliveSlots(sinceHour, untilHour),
  ]);
  const counts = new Map(online.map((row) => [row.hour, row.counts]));
  const covered = new Map(
    alive.map((row) => [row.hour, sum(slotBits(row.slots))]),
  );
  return Array.from({ length: untilHour - sinceHour }, (_, index) => {
    const hour = sinceHour + index;
    const slots = counts.get(hour) ?? [];
    return {
      hour,
      nodeSlots: sum(slots),
      peak: Math.max(0, ...slots),
      coveredSlots: covered.get(hour) ?? 0,
    };
  });
}

export async function rollupNetworkHours(
  storage: NetworkHistoryStorage,
  now: number,
) {
  const first = windowFloor(now);
  const done = new Set(
    (await storage.networkHours(first, settledHour(now))).map(
      (row) => row.hour,
    ),
  );
  let newest = settledHour(now) - 1;
  while (newest >= first && done.has(newest)) newest--;
  if (newest < first) return 0;
  let oldest = newest;
  while (
    oldest > first &&
    !done.has(oldest - 1) &&
    newest + 1 - oldest < NETWORK_HISTORY.rollupHoursPerRun
  )
    oldest--;
  const rows = await summarizeHours(storage, oldest, newest + 1);
  await storage.saveNetworkHours(rows);
  return rows.length;
}

function bucketEntry(
  start: number,
  end: number,
  hours: ReadonlyMap<number, NetworkHourRow>,
  now: number,
) {
  const rows = [];
  for (let hour = start / UPTIME.hourMs; hour < end / UPTIME.hourMs; hour++)
    rows.push(hours.get(hour));
  const known = rows.filter((row): row is NetworkHourRow => row !== undefined);
  const expectedSlots =
    (Math.min(end, (slotOf(now) + 1) * UPTIME.slotMs) - start) / UPTIME.slotMs;
  if (known.length !== rows.length)
    return {
      start,
      end,
      state: NETWORK_DAY_STATES.PENDING,
      averageOnline: null,
      peak: null,
      nodeSlots: null,
      coveredSlots: null,
      expectedSlots,
    };
  const nodeSlots = sum(known.map((row) => row.nodeSlots));
  return {
    start,
    end,
    state:
      end > now - NETWORK_HISTORY.settleSlots * UPTIME.slotMs
        ? NETWORK_DAY_STATES.PARTIAL
        : NETWORK_DAY_STATES.FINAL,
    averageOnline: ratio(nodeSlots, expectedSlots),
    peak: Math.max(0, ...known.map((row) => row.peak)),
    nodeSlots,
    coveredSlots: sum(known.map((row) => row.coveredSlots)),
    expectedSlots,
  };
}

export async function networkWindowPage(
  storage: NetworkHistoryStorage,
  window: NetworkWindow,
  now: number,
) {
  const startHour = window.start / UPTIME.hourMs;
  const endHour = window.end / UPTIME.hourMs;
  const rolled = await storage.networkHours(startHour, endHour);
  const summarized = new Set(rolled.map((row) => row.hour));
  let liveHour = endHour;
  while (
    liveHour > startHour &&
    !summarized.has(liveHour - 1) &&
    endHour - liveHour < NETWORK_HISTORY.liveMaxHours
  )
    liveHour--;
  const live = await summarizeHours(storage, liveHour, endHour);
  const hours = new Map([...rolled, ...live].map((row) => [row.hour, row]));
  const points = [window.start, ...window.cuts, window.end];
  const history = points
    .slice(1)
    .map((end, index) => bucketEntry(points[index]!, end, hours, now));
  return JSON.stringify({
    start: window.start,
    end: window.end,
    slotMs: UPTIME.slotMs,
    history,
    generatedAt: now,
  });
}
