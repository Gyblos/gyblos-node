import { EVENT } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { COHORT } from './constants';

const { minimum } = COHORT;
const stages = ['signed', 'registered', 'keys', 'activated'] as const;
const protectedCounts = stages
  .map(
    (value) =>
      `CASE WHEN sum(${value})>=${minimum} THEN sum(${value}) END ${value}`,
  )
  .join(',');
const group = (dimension: string, column: string) =>
  `SELECT '${dimension}' dimension,${column} label,count(*) views,sum(clicked) clicked,sum(arrived) arrived,count(owner) accounts,${protectedCounts}
 FROM measures GROUP BY label HAVING count(owner)>=${minimum}`;
const groups = [
  group('all', "'all'"),
  ...['source', 'referrer', 'campaign', 'language'].map((name) =>
    group(name, name),
  ),
].join(' UNION ALL ');
const query = `SELECT * FROM (WITH window AS (SELECT ? start,? until), eligible AS (
 SELECT l.id,f.owner,row_number() OVER(PARTITION BY f.owner ORDER BY l.arrived,l.received,l.id) n
 FROM analytics_landings l JOIN analytics_facts f ON f.name=? AND f.operation=l.visit CROSS JOIN window
 WHERE l.clicked<until AND l.arrived<until AND f.occurred<until
), visits AS (
 SELECT l.id,l.source,l.referrer,l.campaign,l.language,coalesce(l.clicked<until,0) clicked,coalesce(l.clicked<until AND l.arrived<until,0) arrived,
 t.owner,min(f.occurred) FILTER(WHERE f.name=?) signed,min(f.occurred) FILTER(WHERE f.name=?) signup,
 min(f.occurred) FILTER(WHERE f.name=?) issued,min(f.occurred) FILTER(WHERE f.name=?) used
 FROM analytics_landings l CROSS JOIN window LEFT JOIN eligible t ON t.id=l.id AND t.n=1
 LEFT JOIN analytics_facts f ON f.owner=t.owner AND f.occurred>=l.arrived AND f.occurred<until AND f.name IN (?,?,?,?)
 WHERE l.received>=start AND l.received<until GROUP BY l.id
), measures AS (
 SELECT source,referrer,campaign,language,clicked,arrived,owner,signed IS NOT NULL signed,
 coalesce(signed>=signup,0) registered,coalesce(signed>=signup AND issued>=signed,0) keys,
 coalesce(signed>=signup AND issued>=signed AND used>=issued,0) activated FROM visits
) ${groups} ORDER BY dimension,label)`;
export function landingTotals(db: D1Database, from: number, through: number) {
  const facts = [EVENT.SESSION, EVENT.SIGNUP, EVENT.KEY, EVENT.EXTERNAL];
  return db.prepare(query).bind(from, through, EVENT.VISIT, ...facts, ...facts);
}
