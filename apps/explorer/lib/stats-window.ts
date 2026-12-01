import { COLLECTOR_URL } from './config';
import { ALL_TIME, FETCH, RANGE, UNITS } from './constants';
import { fetchJson } from './fetch-json';
import { windowQuery, type RangeDays, type StatsWindow } from './range';
import { list, num, record, SourceShapeError } from './validate';

const utcDay = (time: number) =>
  new Date(time).toISOString().slice(0, RANGE.dayPrecision);

export async function readWindow(
  resource: string,
  window: StatsWindow,
  withCuts = true,
) {
  const body = record(
    await fetchJson(
      `${COLLECTOR_URL}/stats/${resource}${windowQuery(window, withCuts)}`,
      resource,
      FETCH.maxStatsBytes,
    ),
    resource,
  );
  if (
    body.start !== window.start ||
    body.end !== window.end ||
    (window.all ? body.range !== ALL_TIME : body.range !== undefined)
  )
    throw new SourceShapeError('Unexpected stats window');
  return body;
}

export function windowBuckets(
  body: Record<string, unknown>,
  window: StatsWindow,
  withCuts = true,
) {
  const points = [window.start, ...(withCuts ? window.cuts : []), window.end];
  const buckets = list(body.buckets, 'buckets').map((value) =>
    record(value, 'bucket'),
  );
  if (
    buckets.length !== points.length - 1 ||
    buckets.some(
      (bucket, index) =>
        num(bucket.start, 'bucket.start') !== points[index] ||
        num(bucket.end, 'bucket.end') !== points[index + 1],
    )
  )
    throw new SourceShapeError('Unexpected stats buckets');
  return buckets;
}

export function completeDaysQuery(
  days: RangeDays,
  now: number,
  before = false,
) {
  const end = before && days !== ALL_TIME ? now - days * UNITS.msPerDay : now;
  const last = utcDay(end - UNITS.msPerDay);
  if (days === ALL_TIME)
    return { query: `?range=${ALL_TIME}&to=${last}`, last };
  const from = utcDay(end - days * UNITS.msPerDay);
  return { query: `?from=${from}&to=${last}`, last };
}

export async function readCompleteDays(
  resource: string,
  days: RangeDays,
  now: number,
  before = false,
) {
  const { query, last } = completeDaysQuery(days, now, before);
  const body = record(
    await fetchJson(
      `${COLLECTOR_URL}/stats/${resource}${query}`,
      resource,
      FETCH.maxStatsBytes,
    ),
    resource,
  );
  if (body.to !== last) throw new SourceShapeError('Unexpected stats window');
  if (days !== ALL_TIME) {
    if (body.from !== new URLSearchParams(query).get('from'))
      throw new SourceShapeError('Unexpected stats window');
    return body;
  }
  if (
    body.range !== ALL_TIME ||
    typeof body.historyAvailable !== 'boolean' ||
    typeof body.from !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.from) ||
    body.from > last ||
    !Number.isFinite(Date.parse(body.from)) ||
    utcDay(Date.parse(body.from)) !== body.from ||
    (!body.historyAvailable && body.from !== last)
  )
    throw new SourceShapeError('All-time history unavailable');
  return body;
}
