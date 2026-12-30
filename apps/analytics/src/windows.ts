import { ACTION, EVENT } from '@gyblos/sdk-analytics';
import type { D1Database, D1Result, D1Row } from '@gyblos/worker/d1';

import { landingTotals } from './acquisition';
import { clientSummary, clientTotals } from './client-timing';
import { COHORT } from './constants';
import { onboarding } from './onboarding';

const { day, week, minimum } = COHORT;
const names = {
  signup: EVENT.SIGNUP,
  sessions: EVENT.SESSION,
  created: EVENT.KEY,
  revoked: EVENT.REVOKED,
  played: EVENT.PLAYED,
  external: EVENT.EXTERNAL,
  ordered: EVENT.ORDER,
  credited: EVENT.CREDIT,
} as const;
const stages = Object.values(names);
const activity = `SELECT name,COUNT(*) attempts,COUNT(DISTINCT owner) people
 FROM analytics_facts INDEXED BY facts_window WHERE occurred>=? AND occurred<? AND name IN (${stages.map(() => '?').join(',')})
 GROUP BY name HAVING COUNT(DISTINCT owner)>=${minimum} ORDER BY name`;
const visitors = `SELECT * FROM (WITH sessions AS (
 SELECT i.visit,f.owner,
 max(i.name=? AND i.dimension=?) visited,sum(i.name=?) clicks
 FROM analytics_intents i LEFT JOIN analytics_facts f ON f.name=? AND f.operation=i.visit AND f.occurred<?
 WHERE i.occurred>=? AND i.occurred<? AND i.visit IS NOT NULL
 GROUP BY i.visit,f.owner
)
 SELECT sum(visited) visits,sum(visited AND clicks>0) clicked,
 sum(visited AND clicks>0 AND owner IS NOT NULL) linked,sum(clicks) total
 FROM sessions HAVING count(DISTINCT owner) FILTER(WHERE visited AND clicks>0)>=${minimum})`;
const surfaces = `SELECT CASE WHEN i.name=? THEN i.name ELSE i.dimension END action,
 count(*) attempts,count(DISTINCT f.owner) accounts FROM analytics_intents i
 JOIN analytics_facts f ON f.operation=i.visit AND f.name=? AND f.occurred<?
 WHERE i.occurred>=? AND i.occurred<? AND i.name NOT IN (?,?)
 GROUP BY action HAVING count(DISTINCT f.owner)>=${minimum} ORDER BY action`;
const trend = `SELECT day,count(*) accounts FROM analytics_activity WHERE day>=? AND day<?
 GROUP BY day HAVING count(*)>=${minimum} ORDER BY day`;
const core = `SELECT count(*) users FROM (SELECT owner FROM analytics_activity WHERE day>=? AND day<? GROUP BY owner HAVING count(*)>=2) HAVING count(*)>=${minimum}`;
function events(rows: D1Row[]) {
  return rows.map((row) => ({
    stage: Object.entries(names).find(([, name]) => row.name === name)?.[0],
    attempts: row.attempts,
    people: row.people,
  }));
}
export function windowQueries(db: D1Database, through: number, days: number) {
  const start = through - day * days;
  return [
    db.prepare(activity).bind(start, through, ...stages),
    db.prepare(activity).bind(start - day * days, start, ...stages),
    db
      .prepare(visitors)
      .bind(
        EVENT.ACTION,
        ACTION.VISIT,
        EVENT.LOGIN,
        EVENT.VISIT,
        through,
        start,
        through,
      ),
    db
      .prepare(surfaces)
      .bind(
        EVENT.TOPUP,
        EVENT.VISIT,
        through,
        start,
        through,
        EVENT.LOGIN,
        EVENT.RESPONSE,
      ),
    db.prepare(trend).bind(start, through),
    db.prepare(core).bind(through - 2 * day * week, through - day * week),
    onboarding(db, through, days),
    landingTotals(db, start, through),
    clientTotals(db, start, through),
  ];
}
export function windowResults(results: D1Result[], days: number) {
  const [
    current,
    previous,
    visitors,
    actions,
    series,
    core,
    path,
    landing,
    client,
  ] = results;
  if (
    !current?.results ||
    !previous?.results ||
    !visitors?.results ||
    !actions?.results ||
    !series?.results ||
    !path?.results ||
    !landing?.results ||
    !client?.results ||
    !core?.results
  )
    throw Error('Report unavailable');
  const row = visitors.results[0];
  return {
    events: events(current.results),
    loginClicks: row?.total ?? null,
    period: {
      days,
      landing: landing.results,
      client: clientSummary(client.results[0]),
      path: path.results[0] ?? null,
      previous: events(previous.results),
      previousCore: core.results[0]?.users ?? null,
      visits: row
        ? { visits: row.visits, clicked: row.clicked, linked: row.linked }
        : null,
      actions: actions.results,
      series: series.results,
    },
  };
}
