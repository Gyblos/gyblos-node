import { DISCOVERY_URL } from './config';
import {
  COVERAGE_STATES,
  SELLERS_ONLINE,
  type CoverageState,
} from './constants';
import { fetchBoundedJson } from './fetch-json';
import { calendarDays, windowQuery, windowSlots, type Slot } from './range';
import type { SellersOnlineDay } from './sellers-online';
import { list, record, SourceShapeError } from './validate';

const HISTORY = 'network history';
const HISTORY_STATES: readonly CoverageState[] = [
  COVERAGE_STATES.FINAL,
  COVERAGE_STATES.PARTIAL,
  COVERAGE_STATES.PENDING,
];
const METRICS = ['averageOnline', 'peak', 'coveredSlots'] as const;

export interface SellersOnlineHistory {
  days: SellersOnlineDay[];
  error: boolean;
}

function count(value: unknown, where: string, integer = true) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    (integer && !Number.isInteger(value))
  )
    throw new SourceShapeError(where);
  return value;
}

function parseDay(raw: unknown, slot: Slot): SellersOnlineDay {
  const source = record(raw, 'network day');
  const state = HISTORY_STATES.find((option) => option === source.state);
  if (source.start !== slot.start || source.end !== slot.end || !state)
    throw new SourceShapeError('network day');
  const pending = state === COVERAGE_STATES.PENDING;
  const [averageOnline, peak, coveredSlots] = METRICS.map((field) => {
    if (pending && source[field] === null) return null;
    if (pending) throw new SourceShapeError(`network day.${field}`);
    return count(
      source[field],
      `network day.${field}`,
      field !== 'averageOnline',
    );
  });
  const expectedSlots = count(
    source.expectedSlots,
    'network day.expectedSlots',
  );
  if (!expectedSlots) throw new SourceShapeError('network day.expectedSlots');
  return {
    day: slot.day,
    tick: slot.tick,
    state,
    averageOnline: averageOnline ?? null,
    peak: peak ?? null,
    coveredSlots: coveredSlots ?? null,
    expectedSlots,
  };
}

export async function getSellersOnlineHistory(
  now: number,
  zone: string,
): Promise<SellersOnlineHistory> {
  try {
    const window = calendarDays(SELLERS_ONLINE.fetchDays, now, zone);
    const slots = windowSlots(window, zone, now);
    const url = `${DISCOVERY_URL}${SELLERS_ONLINE.path}${windowQuery(window)}`;
    const source = record(await fetchBoundedJson(url, HISTORY), HISTORY);
    if (source.start !== window.start || source.end !== window.end)
      throw new SourceShapeError(`${HISTORY} window`);
    const history = list(source.history, `${HISTORY}.history`);
    if (history.length !== slots.length)
      throw new SourceShapeError(`${HISTORY} length`);
    const days = history.map((raw, index) => parseDay(raw, slots[index]!));
    const settled = days.findLastIndex(
      (day) => day.state !== COVERAGE_STATES.PARTIAL,
    );
    if (
      days.some(
        (day, index) =>
          index < settled && day.state === COVERAGE_STATES.PARTIAL,
      )
    )
      throw new SourceShapeError(`${HISTORY} order`);
    return { days, error: false };
  } catch {
    return { days: [], error: true };
  }
}
