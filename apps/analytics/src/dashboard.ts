import { EVENT } from '@gyblos/sdk-analytics';

import type { Bindings } from './app';
import { COHORT, INGEST } from './constants';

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
const names = {
  sessions: EVENT.SESSION,
  created: EVENT.KEY,
  revoked: EVENT.REVOKED,
  external: EVENT.EXTERNAL,
  credited: EVENT.CREDIT,
} as const;
const stages = Object.values(names);
const activity = `SELECT name,COUNT(*) attempts,COUNT(DISTINCT owner) people
 FROM analytics_facts WHERE occurred>=? AND occurred<? AND name IN (${stages.map(() => '?').join(',')})
 GROUP BY name HAVING COUNT(DISTINCT owner)>=${minimum}`;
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
) {
  if (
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
  const [audit, cohorts, events, active, clicks] = await db.batch([
    db
      .prepare('INSERT INTO analytics_reads(operator,accessed) VALUES(?,?)')
      .bind(operator, now),
    db
      .prepare(
        `SELECT signup_day,through,signups,${columns} FROM analytics_cohorts
 WHERE version=? AND signup_day>=? AND signup_day<? AND signups>=? ORDER BY signup_day DESC`,
      )
      .bind(version, through - retention * day, through, minimum),
    db.prepare(activity).bind(start, through, ...stages),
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
    db
      .prepare(
        `SELECT COUNT(*) total FROM analytics_intents WHERE name=? AND occurred>=? AND occurred<? HAVING COUNT(*)>=${minimum}`,
      )
      .bind(EVENT.LOGIN, start, through),
  ]);
  if (
    audit?.meta.changes !== 1 ||
    !cohorts?.results ||
    !events?.results ||
    !active?.results ||
    !clicks?.results
  )
    throw Error('Report unavailable');
  return {
    through,
    cohorts: cohorts.results,
    events: events.results.map((row) => ({
      stage: Object.entries(names).find(([, name]) => name === row.name)?.[0],
      attempts: row.attempts,
      people: row.people,
    })),
    active: active.results[0] ?? null,
    loginClicks: clicks.results[0]?.total ?? null,
  };
}
