import { ACTION, EVENT } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { COHORT } from './constants';

const { day, week, minimum } = COHORT;
const followUp = week * day;
const steps = [
  'registered',
  'keys',
  'external',
  'returned',
  'paid',
  'repeated',
] as const;
const protectedCounts = steps
  .map(
    (field) =>
      `CASE WHEN sum(${field})>=${minimum} THEN sum(${field}) END AS ${field}`,
  )
  .join(',');
const path = `SELECT * FROM (WITH arrivals AS (
 SELECT visit,min(occurred) start FROM analytics_intents
 WHERE name='${EVENT.ACTION}' AND dimension='${ACTION.VISIT}' AND visit IS NOT NULL
 GROUP BY visit HAVING min(occurred)>=? AND min(occurred)<?
), visits AS (
 SELECT a.visit,a.start,min(c.occurred) click FROM arrivals a LEFT JOIN analytics_intents c
 ON c.visit=a.visit AND c.name='${EVENT.LOGIN}' AND c.occurred>=a.start AND c.occurred<a.start+${followUp}
 GROUP BY a.visit
), signins AS (
 SELECT v.visit,v.start,v.click,l.owner,min(s.occurred) login FROM visits v
 JOIN analytics_facts l ON l.name='${EVENT.VISIT}' AND l.operation=v.visit
 JOIN analytics_facts s ON s.owner=l.owner AND s.name='${EVENT.SESSION}' AND s.occurred>=max(v.click,l.occurred) AND s.occurred<v.start+${followUp}
 GROUP BY v.visit,l.owner
), signed AS (
 SELECT owner,visit,start,click,login,row_number() OVER(PARTITION BY owner ORDER BY login,start,visit) n FROM signins
), milestones AS (
 SELECT s.owner,min(f.occurred) FILTER(WHERE f.name='${EVENT.SIGNUP}' AND f.occurred BETWEEN s.click AND s.login) signup,
 min(f.occurred) FILTER(WHERE f.name='${EVENT.KEY}' AND f.occurred>=s.login) issued,
 min(f.occurred) FILTER(WHERE f.name='${EVENT.EXTERNAL}') api,
 min(f.occurred) FILTER(WHERE f.name='${EVENT.EXTERNAL}' AND f.occurred/${day}=s.login/${day}+1) again,
 min(f.occurred) FILTER(WHERE f.name='${EVENT.CREDIT}') firstCredit,
 count(DISTINCT f.operation) FILTER(WHERE f.name='${EVENT.CREDIT}') credits
 FROM signed s JOIN analytics_facts f ON f.owner=s.owner AND f.occurred<s.start+${followUp}
 WHERE s.n=1 GROUP BY s.owner
), stages AS (
 SELECT *,signup IS NOT NULL registered,signup IS NOT NULL AND issued IS NOT NULL AS keys,
 signup IS NOT NULL AND api>=issued external FROM milestones
), active AS (
 SELECT *,external AND api/${day}=signup/${day} AND again>api returned FROM stages
), outcome AS (
 SELECT *,returned AND firstCredit>=again paid,returned AND firstCredit>=again AND credits>=2 repeated FROM active
)
 SELECT (SELECT count(*) FROM visits) visits,(SELECT count(click) FROM visits) clicked,
 (SELECT count(*) FROM signins) verified,count(*) signed,${protectedCounts} FROM outcome HAVING count(*)>=${minimum})`;
export function onboarding(db: D1Database, through: number, days: number) {
  return db
    .prepare(path)
    .bind(through - followUp - days * day, through - followUp);
}
