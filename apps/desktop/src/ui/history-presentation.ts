// Pure local-history selection and financial summaries. Never performs payments or invents records.
import {
  HISTORY,
  HISTORY_METHOD,
  type HistoryMethod,
} from './history-constants';

export {
  HISTORY_METHOD,
  HISTORY_PERIOD,
  HISTORY_SOURCE,
} from './history-constants';
export function referenceHeading(method: HistoryMethod) {
  return method === HISTORY_METHOD.USDC ? 'Tx hash' : 'Reference';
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
