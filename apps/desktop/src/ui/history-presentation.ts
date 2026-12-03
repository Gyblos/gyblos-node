import { HISTORY } from './history-constants';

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

export function activityDate(value: number) {
  if (!Number.isFinite(new Date(value).getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}
