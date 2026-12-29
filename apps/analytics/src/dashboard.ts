import { preparedReport, prepareReports } from '@gyblos/worker/prepared';

import type { Bindings } from './app';
import { COHORT, INGEST } from './constants';
import { receiverHealth } from './health';
import { windowQueries, windowResults } from './windows';

const { day, week, month, retention, version, minimum } = COHORT;
const pairs = [
  ['activated', 'activation_eligible'],
  ['paid', 'paid_eligible'],
  ['repeated', 'repeat_eligible'],
  ['retained_d1', 'eligible_d1'],
  ['retained_d7', 'eligible_d7'],
  ['retained_d30', 'eligible_d30'],
] as const;
const columns = pairs
  .flatMap(([count, eligible]) =>
    [count, eligible].map(
      (field) =>
        `CASE WHEN ${eligible}>=${minimum} THEN ${field} END AS ${field}`,
    ),
  )
  .join(',');
const usage = `SELECT COUNT(*) monthly,
 CASE WHEN SUM(last_day>=?)>=${minimum} THEN SUM(last_day>=?) END weekly,
 CASE WHEN SUM(last_day>=?)>=${minimum} THEN SUM(last_day>=?) END daily,
 CASE WHEN SUM(active>=2)>=${minimum} THEN SUM(active>=2) END core
 FROM (SELECT owner,max(day) last_day,sum(day>=?) active FROM analytics_activity
 WHERE day>=? AND day<? GROUP BY owner) HAVING COUNT(*)>=${minimum}`;
type Source = Pick<
  Bindings,
  'ANALYTICS_DB' | 'ANALYTICS_ENABLED' | 'REPORTS_ENABLED'
>;
function enabled(source: Source) {
  return (
    source.REPORTS_ENABLED === INGEST.enabled &&
    source.ANALYTICS_ENABLED === INGEST.enabled
  );
}
const reader = (value: unknown): value is string =>
  typeof value === 'string' && /^reader-[0-9]{2,6}$/u.test(value);
function auditRead(source: Source, operator: string, now: number) {
  return source.ANALYTICS_DB.prepare(
    'INSERT INTO analytics_reads(operator,accessed) VALUES(?,?)',
  ).bind(operator, now);
}
function settings({ ANALYTICS_DB: db }: Source, now: number) {
  return {
    db,
    week,
    day,
    through: now - (now % day),
    now,
    policy: version,
    volume: db.prepare(
      'SELECT 1 FROM analytics_facts INDEXED BY facts_window WHERE occurred>=? AND occurred<? LIMIT 1 OFFSET ?',
    ),
  };
}
export async function prepareDashboard(source: Source, now: number) {
  if (!enabled(source)) return;
  const context = settings(source, now);
  return prepareReports(
    context,
    () => receiverHealth(context.db, context.through).catch(() => null),
    async (days, delivery) => ({
      ...(await totals(source, now, days, undefined, delivery)),
      preparedAt: now,
    }),
  );
}
export async function operatorDashboard(
  source: Source,
  operator: unknown,
  now: number,
  days: number = week,
) {
  if (!enabled(source) || !reader(operator)) return null;
  return preparedReport(
    settings(source, now),
    days,
    () => readDashboard(source, operator, now, days),
    auditRead(source, operator, now),
  );
}
export async function readDashboard(
  bindings: Source,
  operator: unknown,
  now: number,
  days: number = week,
) {
  if (
    (days !== week && days !== 2 * week) ||
    !enabled(bindings) ||
    !reader(operator)
  )
    return null;
  return totals(bindings, now, days, operator);
}
async function totals(
  bindings: Source,
  now: number,
  days: number,
  operator?: string,
  delivery?: Awaited<ReturnType<typeof receiverHealth>> | null,
) {
  const db = bindings.ANALYTICS_DB;
  const through = Math.floor(now / day) * day;
  const start = through - week * day;
  const yesterday = through - day;
  const results = await db.batch([
    ...(operator ? [auditRead(bindings, operator, now)] : []),
    db
      .prepare(
        `SELECT signup_day,through,signups,${columns} FROM analytics_cohorts
 WHERE version=? AND signup_day>=? AND signup_day<? AND through>signup_day AND signups>=? ORDER BY signup_day DESC`,
      )
      .bind(version, through - retention * day, through, minimum),

    db
      .prepare(usage)
      .bind(
        start,
        start,
        yesterday,
        yesterday,
        start,
        through - month * day,
        through,
      ),
    ...windowQueries(db, through, days),
  ]);
  if (operator && results.shift()?.meta.changes !== 1)
    throw Error('Report unavailable');
  const [cohorts, active, ...windows] = results;
  if (!cohorts?.results || !active?.results) throw Error('Report unavailable');
  return {
    through,
    delivery:
      delivery === undefined
        ? await receiverHealth(db, through).catch(() => null)
        : delivery,
    cohorts: cohorts.results,
    active: active.results[0] ?? null,
    ...windowResults(windows, days),
  };
}
