// Pure local-history selection and financial summaries. Never performs payments or invents records.
import {
  HISTORY,
  HISTORY_METHOD,
  HISTORY_RANGE,
  HISTORY_RANGE_DAYS,
  type HistoryMethod,
  type HistoryRange,
} from './history-constants';

export const HISTORY_RANGE_OPTIONS = Object.values(HISTORY_RANGE).map(
  (value) => ({ value, label: value }),
);
export function referenceHeading(method: HistoryMethod) {
  return method === HISTORY_METHOD.USDC ? 'Tx hash' : 'Reference';
}
export function historyRangeStart(range: HistoryRange, now: number) {
  const days = HISTORY_RANGE_DAYS[range];
  return days === null ? 0 : now - days * HISTORY.DAY_MS;
}
export function shortReference(value: string) {
  return value.length > HISTORY.REFERENCE_LENGTH
    ? value.slice(0, HISTORY.REFERENCE_PREFIX) +
        '…' +
        value.slice(-HISTORY.REFERENCE_SUFFIX)
    : value;
}

export function historyDate(at: number) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(at);
}
