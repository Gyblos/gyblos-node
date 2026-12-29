import type { D1Database } from '@gyblos/worker/d1';

import {
  ANALYSIS,
  LIMITS,
  METHODS,
  OBSERVATION,
  PLAYGROUND,
  PRODUCT,
  PROVIDERS,
  REPORT_MINIMUM,
  RESULT,
  STATUS,
} from '../constants';
import { accounts } from './consent';
import { discrepancy, financialGroups, mapping, supply } from './economy';
import { acquisition, members, rows, type Settings } from './friction';
import { postedCredit, posting } from './posted-credit';
import { knownModels } from './signals';

const { day } = LIMITS;
const week = LIMITS.week * day;
const hours = week / OBSERVATION.hour;
const { p95, percent } = ANALYSIS;
const minimum = REPORT_MINIMUM;
const coverage = `SELECT count(*) total,min(timings) timings,min(orders) orders FROM product_coverage
 WHERE hour>=? AND hour<? AND hour%${OBSERVATION.hour}=0`;
const latency = `SELECT * FROM (WITH ${mapping}, samples AS (
 SELECT s.label,m.owner,t.first_output elapsed FROM managed_calls m
 JOIN mapping s ON m.seller=s.node JOIN requests r ON r.id=m.id AND r.key_id=m.key_id AND r.owner=m.owner
 JOIN inference_timings t ON t.id=r.id WHERE r.started>=? AND r.started<? AND r.key_id<>'${PLAYGROUND}'
 AND r.status='${RESULT.OK}' AND r.provider='${PROVIDERS.MANAGED}' AND t.version=${OBSERVATION.version}
 AND t.streamed=1 AND t.finalized=1 AND t.outcome=r.status AND t.first_output BETWEEN 0 AND t.duration
), ranked AS (SELECT *,count(*) OVER(PARTITION BY label) calls,
 row_number() OVER(PARTITION BY label ORDER BY elapsed) n FROM samples)
 SELECT label,count(DISTINCT owner) accounts,calls,
 max(elapsed) FILTER(WHERE n=(calls*${p95}+${percent - 1})/${percent}) p95
 FROM ranked GROUP BY label HAVING count(DISTINCT owner)>=${minimum} ORDER BY label)`;
const cards = `SELECT * FROM (WITH ${members}
 SELECT count(DISTINCT o.owner) accounts,count(*) attempts,
 count(*) FILTER(WHERE c.reason='${ANALYSIS.failed}' AND l.seq IS NULL) failed
 FROM credit_orders o JOIN members m ON o.owner=m.owner
 LEFT JOIN product_checkout c ON c.owner=o.owner AND c.id=o.id
 LEFT JOIN credit_ledger l ON ${posting}
 WHERE o.method='${METHODS.CARD}' AND o.checkout IS NOT NULL AND o.created>=m.since AND o.created>=? AND o.created<?
 HAVING count(DISTINCT o.owner)>=${minimum} AND min(CASE WHEN l.seq IS NULL OR (${postedCredit}) THEN 1 ELSE 0 END)=1)`;
const pressure = `SELECT * FROM (WITH ${members}, demand AS (
 SELECT r.owner, r.provider || '/' || r.model model,
 (r.status='${RESULT.ERROR}' AND r.code=${STATUS.BUSY} AND c.id IS NULL) lost
 FROM requests r JOIN members m ON m.owner=r.owner LEFT JOIN managed_calls c ON c.id=r.id
 WHERE r.started>=m.since AND r.started>=? AND r.started<? AND r.key_id<>'${PLAYGROUND}'
 AND r.provider='${PROVIDERS.MANAGED}' AND r.provider || '/' || r.model IN (SELECT value FROM json_each(?))
 AND (c.id IS NOT NULL OR (r.status='${RESULT.ERROR}' AND r.code=${STATUS.BUSY})))
 SELECT model,count(DISTINCT owner) accounts,count(*) attempts,sum(lost) rejected,
 count(DISTINCT owner) FILTER(WHERE lost) affected FROM demand
 GROUP BY model HAVING count(DISTINCT owner)>=${minimum} ORDER BY model)`;

type Scope = { db: D1Database; list: string; routes: string; models: string };
async function sample(
  { db, list, routes, models }: Scope,
  end: number,
  signup: boolean,
  timings: boolean,
  orders: boolean,
) {
  const start = end - week;
  const [cohort, checkout, times, requests] = await db.batch([
    db.prepare(acquisition).bind(list, start - week, start),
    db.prepare(cards).bind(list, start, end),
    db.prepare(latency).bind(routes, start, end),
    db.prepare(pressure).bind(list, start, end, models),
  ]);
  return {
    activation: signup ? (rows(cohort)[0] ?? null) : null,
    cards: orders ? (rows(checkout)[0] ?? null) : null,
    latency: timings ? rows(times) : [],
    capacity: rows(requests),
  };
}
async function margins({ db, routes, models }: Scope, end: number) {
  const start = end - week;
  const [data, check] = await db.batch([
    db.prepare(financialGroups).bind(routes, start, end, models),
    db.prepare(discrepancy).bind(routes, start, end, start, end),
  ]);
  return rows(check)[0]?.broken === 0
    ? rows(data).filter((row) => row.dimension === 'model')
    : [];
}
export async function compare(
  db: D1Database,
  settings: Settings,
  cutoff: number,
) {
  const approved = accounts(settings);
  if (
    settings.PRODUCT_ANALYTICS !== PRODUCT.enabled ||
    approved.length < minimum
  )
    return null;
  const through =
    cutoff - ((cutoff / day + ANALYSIS.mondayOffset) % LIMITS.week) * day;
  const [last, prior, earlier] = await db.batch(
    [through, through - week, through - 2 * week].map((end) =>
      db.prepare(coverage).bind(end - week, end),
    ),
  );
  const latestHours = rows(last)[0];
  const priorHours = rows(prior)[0];
  if (latestHours?.total !== hours || priorHours?.total !== hours) return null;
  const scope = {
    db,
    list: JSON.stringify(approved),
    models: JSON.stringify(knownModels(settings.ANALYTICS_MODELS)),
    routes: JSON.stringify(supply(settings)),
  };
  const mature = rows(earlier)[0]?.total === hours;
  const [previous, latest, margin] = await Promise.all([
    sample(
      scope,
      through - week,
      mature,
      priorHours.timings === 1,
      priorHours.orders === 1,
    ),
    sample(
      scope,
      through,
      true,
      latestHours.timings === 1,
      latestHours.orders === 1,
    ),
    margins(scope, through),
  ]);
  return { through, previous, latest, margin };
}
