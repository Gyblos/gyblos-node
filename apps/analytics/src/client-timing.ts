import {
  EVENT,
  CLIENT_LIMIT as LIMIT,
  CLIENT_OUTCOME as OUTCOME,
  VERSION,
} from '@gyblos/sdk-analytics';
import type { D1Database, D1Row } from '@gyblos/worker/d1';

import { COHORT } from './constants';

const ranks = [LIMIT.p50, LIMIT.p90, LIMIT.p95, LIMIT.p99]
  .map(
    (p) =>
      `max(ms) FILTER(WHERE position=(size*${p}+${LIMIT.percent - 1})/${LIMIT.percent}) p${p}`,
  )
  .join(',');
const query = `SELECT * FROM (WITH readings AS MATERIALIZED (
 SELECT f.owner, json_extract(i.dimension,'$[0]') streamed,
 json_extract(i.dimension,'$[1]') outcome,json_extract(i.dimension,'$[2]') ms
 FROM analytics_intents i JOIN analytics_facts f ON f.operation=i.visit AND f.name=?
 WHERE i.name=? AND i.version=? AND i.occurred>=? AND i.occurred<? AND f.occurred<?
), totals AS (
 SELECT count(DISTINCT owner) accounts,count(*) samples,
 CASE WHEN count(DISTINCT owner) FILTER(WHERE streamed=1)>=${COHORT.minimum} THEN sum(streamed) END streamed,
 CASE WHEN count(DISTINCT owner) FILTER(WHERE streamed=1)>=${COHORT.minimum} THEN count(ms) END observed,
 sum(outcome=?) completed,sum(outcome=?) cancelled,sum(outcome=?) interrupted,
 sum(outcome=?) failed,sum(outcome=?) empty
 FROM readings HAVING count(DISTINCT owner)>=${COHORT.minimum}
), positions AS (
 SELECT owner,ms,row_number() OVER (ORDER BY ms) position,count(*) OVER () size
 FROM readings WHERE outcome=? AND streamed=1 AND ms IS NOT NULL
), timing AS (
 SELECT count(DISTINCT owner) owners,count(*) measured,${ranks}
 FROM positions HAVING count(DISTINCT owner)>=${COHORT.minimum}
)
 SELECT totals.*,timing.* FROM totals LEFT JOIN timing ON 1)`;
export function clientTotals(db: D1Database, start: number, through: number) {
  return db
    .prepare(query)
    .bind(
      EVENT.VISIT,
      EVENT.RESPONSE,
      VERSION,
      start,
      through,
      through,
      OUTCOME.complete,
      OUTCOME.cancelled,
      OUTCOME.interrupted,
      OUTCOME.failed,
      OUTCOME.empty,
      OUTCOME.complete,
    );
}
export function clientSummary(row?: D1Row) {
  if (!row) return null;
  const { owners, measured, p50, p90, p95, p99 } = row;
  return {
    accounts: row.accounts,
    samples: row.samples,
    streamed: row.streamed,
    observed: row.observed,
    completed: row.completed,
    cancelled: row.cancelled,
    interrupted: row.interrupted,
    failed: row.failed,
    empty: row.empty,
    text:
      owners === null
        ? null
        : { accounts: owners, samples: measured, p50, p90, p95, p99 },
  };
}
