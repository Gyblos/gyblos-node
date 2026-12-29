import type { Bindings } from './app';
import { COHORT, INGEST } from './constants';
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
export async function readDashboard(
  bindings: Pick<
    Bindings,
    'ANALYTICS_DB' | 'ANALYTICS_ENABLED' | 'REPORTS_ENABLED'
  >,
  operator: unknown,
  now: number,
  days: number = week,
) {
  if (
    (days !== week && days !== 2 * week) ||
    bindings.REPORTS_ENABLED !== INGEST.enabled ||
    bindings.ANALYTICS_ENABLED !== INGEST.enabled ||
    typeof operator !== 'string' ||
    !/^reader-[0-9]{2,6}$/u.test(operator)
  )
    return null;
  const db = bindings.ANALYTICS_DB;
  const through = Math.floor(now / day) * day;
  const start = through - week * day;
  const yesterday = through - day;
  const [audit, cohorts, active, ...windows] = await db.batch([
    db
      .prepare('INSERT INTO analytics_reads(operator,accessed) VALUES(?,?)')
      .bind(operator, now),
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
  if (audit?.meta.changes !== 1 || !cohorts?.results || !active?.results)
    throw Error('Report unavailable');
  return {
    through,
    cohorts: cohorts.results,
    active: active.results[0] ?? null,
    ...windowResults(windows, days),
  };
}
