import { type ExplorerNetwork } from './config';
import {
  COVERAGE_NOTES,
  COVERAGE_STATES,
  SELLERS_ONLINE,
  UNITS,
  WINDOW,
  type CoverageState,
} from './constants';
import { fetchJson } from './fetch-json';
import { windowQuery, type Slot } from './range';
import { list, record, SourceShapeError } from './validate';

const HISTORY = 'network history';
const HISTORY_STATES: readonly CoverageState[] = [
  COVERAGE_STATES.FINAL,
  COVERAGE_STATES.PARTIAL,
  COVERAGE_STATES.PENDING,
];
const UNWATCHED = 'no index heartbeat';
const UNRECORDED = 'not recorded';
const METRICS = ['averageOnline', 'peak', 'coveredSlots'] as const;

export interface SellersOnlineHistory {
  readings: OnlineReading[];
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

export interface OnlineReading {
  value: number | null;
  note?: string;
}

function reading(raw: unknown, slot: Slot) {
  const source = record(raw, 'network day');
  const state = HISTORY_STATES.find((option) => option === source.state);
  if (source.start !== slot.start || source.end !== slot.end || !state)
    throw new SourceShapeError('network day');
  const pending = state === COVERAGE_STATES.PENDING;
  const [averageOnline, , coveredSlots] = METRICS.map((field) => {
    if (pending && source[field] === null) return null;
    if (pending) throw new SourceShapeError(`network day.${field}`);
    return count(
      source[field],
      `network day.${field}`,
      field !== 'averageOnline',
    );
  });
  if (!count(source.expectedSlots, 'network day.expectedSlots'))
    throw new SourceShapeError('network day.expectedSlots');
  const unwatched = averageOnline === 0 && coveredSlots === 0;
  const note = unwatched ? UNWATCHED : COVERAGE_NOTES[state];
  return {
    state,
    reading: {
      value: unwatched ? null : (averageOnline ?? null),
      ...(note ? { note } : {}),
    },
  };
}

const historyQuery = (slots: readonly Slot[]) =>
  windowQuery({
    start: slots[0]!.start,
    end: slots.at(-1)!.end,
    cuts: slots.slice(1).map((slot) => slot.start),
    all: false,
    unit: WINDOW.units.DAY,
  });

export async function getSellersOnlineHistory(
  slots: readonly Slot[],
  network: ExplorerNetwork,
): Promise<SellersOnlineHistory> {
  const oldest =
    (slots.at(-1)?.end ?? 0) - SELLERS_ONLINE.maxDays * UNITS.msPerDay;
  const kept = slots.filter((slot) => slot.start >= oldest);
  if (!kept.length) return { readings: [], error: false };
  try {
    const url = `${network.discoveryUrl}${SELLERS_ONLINE.path}${historyQuery(kept)}`;
    const source = record(await fetchJson(url, HISTORY), HISTORY);
    if (source.start !== kept[0]!.start || source.end !== kept.at(-1)!.end)
      throw new SourceShapeError(`${HISTORY} window`);
    const history = list(source.history, `${HISTORY}.history`);
    if (history.length !== kept.length)
      throw new SourceShapeError(`${HISTORY} length`);
    const days = history.map((raw, index) => reading(raw, kept[index]!));
    const partial = (index: number) =>
      days[index]?.state === COVERAGE_STATES.PARTIAL;
    if (days.some((_, index) => partial(index - 1) && !partial(index)))
      throw new SourceShapeError(`${HISTORY} order`);
    return {
      readings: [
        ...slots
          .slice(0, slots.length - kept.length)
          .map(() => ({ value: null, note: UNRECORDED })),
        ...days.map((day) => day.reading),
      ],
      error: false,
    };
  } catch {
    return { readings: [], error: true };
  }
}
