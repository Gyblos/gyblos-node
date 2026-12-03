// Formats observed local session state without inventing transaction dates or capture outcomes.
export function activityDate(value: number) {
  if (!Number.isFinite(new Date(value).getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}
