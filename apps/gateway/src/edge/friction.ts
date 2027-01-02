import type { D1Database, D1Result } from '@gyblos/worker/d1';

import {
  ANALYSIS,
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PRODUCT,
  PROVIDERS,
  REPORT_MINIMUM,
  RESULT,
  STATUS,
} from '../constants';
import { accounts } from './consent';
import { scope } from './product-sources';
import { knownModels } from './signals';
import type { GatewayEnv } from './types';

export type Settings = Pick<
  GatewayEnv,
  | 'PRODUCT_ANALYTICS'
  | 'ANALYTICS_ACCOUNTS'
  | 'ANALYTICS_MODELS'
  | 'INFERENCE_METRICS'
  | 'ANALYTICS_SUPPLY'
  | 'MANAGED_BUYERS'
  | 'GRANT_ATTRIBUTION_FROM'
  | 'GRANT_ATTRIBUTION'
  | 'SETTLEMENT_AUDITS'
  | 'CHANNEL_SNAPSHOT'
>;
const { day } = LIMITS;
const week = LIMITS.week * day;
const month = LIMITS.month * day;
const minimum = REPORT_MINIMUM;
export const members = `members AS (SELECT m.owner,m.since,u.created_at signup FROM product_members m JOIN user u ON m.owner=u.id
 WHERE ${scope})`;
const success = `r.status='${RESULT.OK}' AND r.latency>=0`;
const external = `r.key_id<>'${PLAYGROUND}'`;
const completed = 'r.started+r.latency';
const earlier = (failed: string, refused: string) =>
  `coalesce(min(${failed},${refused}),${failed},${refused})`;
const signups = `WITH ${members},joined AS (
 SELECT * FROM members WHERE signup>=? AND signup<? AND since<=signup
), firsts AS (
 SELECT u.owner,u.signup,
 (SELECT min(k.created_at) FROM apikey k JOIN key_policy p ON p.id=k.id WHERE k.reference_id=u.owner AND k.created_at>=u.signup AND k.created_at<u.signup+${week}) issued,
 min(${completed}) FILTER(WHERE ${success} AND ${external}) api,
 min(${completed}) FILTER(WHERE ${success} AND NOT ${external}) playground,
 min(${completed}) FILTER(WHERE ${external} AND r.status IN ('${RESULT.ERROR}','${RESULT.INTERRUPTED}')) failed,
 (SELECT min(first) FROM product_refusals f WHERE f.owner=u.owner AND first>=u.signup AND first<u.signup+${week}) refused,
 count(*) FILTER (WHERE ${success} AND ${external} AND (${completed})/${day}=u.signup/${day}+1) d1
 FROM joined u LEFT JOIN requests r ON r.owner=u.owner AND r.started>=u.signup AND r.started<u.signup+${week} AND ${completed}<u.signup+${week}
 GROUP BY u.owner
), journey AS (SELECT *,${earlier('failed', 'refused')} error FROM firsts)`;

const summary = `SELECT count(*) accounts,count(issued) keys,count(api) activated,count(*) FILTER(WHERE api>=issued) afterKey,
 sum(d1>0) returned,count(*) FILTER(WHERE error IS NOT NULL AND (api IS NULL OR error<api)) errorsBefore,
 count(*)-count(api) unactivated FROM journey HAVING count(*)>=${minimum}`;
export const acquisition = `SELECT * FROM (${signups} ${summary})`;
const percentile = (rank: number) =>
  `max(elapsed) FILTER (WHERE n=(accounts*${rank}+${ANALYSIS.percent - 1})/${ANALYSIS.percent}) p${rank}`;
const first = `SELECT * FROM (${signups}, summary AS (${summary}),times AS (
 SELECT 'external' kind,api-signup elapsed FROM journey UNION ALL
 SELECT 'playground',playground-signup FROM journey UNION ALL
 SELECT 'error',error-signup FROM journey
), ranked AS (SELECT kind,elapsed,count(*) OVER(PARTITION BY kind) accounts,
 row_number() OVER(PARTITION BY kind ORDER BY elapsed) n FROM times WHERE elapsed>=0),timings AS (
 SELECT kind,accounts samples,${percentile(ANALYSIS.p50)},${percentile(ANALYSIS.p95)}
 FROM ranked WHERE accounts>=${minimum} GROUP BY kind) SELECT * FROM summary LEFT JOIN timings ON 1 ORDER BY kind)`;
const admitted = `(r.provider<>'${PROVIDERS.MANAGED}' OR admitted.id IS NOT NULL)`;
const keys = `SELECT * FROM (WITH ${members},usage AS (
 SELECT k.id,k.reference_id owner,count(r.id)>0 attempted,count(r.id) FILTER(WHERE ${admitted})>0 used,
 count(*) FILTER(WHERE ${admitted} AND ${success} AND ${completed}<k.created_at+${week})>0 successful
 FROM apikey k JOIN key_policy p ON k.id=p.id JOIN members m ON m.owner=k.reference_id
 LEFT JOIN requests r ON r.owner=m.owner AND r.key_id=k.id AND r.started>=k.created_at AND r.started<k.created_at+${week}
 LEFT JOIN managed_calls admitted ON admitted.id=r.id AND admitted.owner=r.owner AND admitted.key_id=r.key_id
 WHERE k.created_at>=? AND k.created_at<? AND k.created_at>=m.since GROUP BY k.id)
 SELECT count(*) issued,count(DISTINCT owner) accounts,sum(attempted) attempted,sum(successful) successful,
 count(DISTINCT owner) FILTER(WHERE successful) successfulOwners,
 sum(NOT used) unused,sum(NOT successful) unsuccessful FROM usage HAVING count(DISTINCT owner)>=${minimum})`;
const successful = `${members},usage AS (
 SELECT r.id,r.owner,r.provider,r.input,r.output,r.provider || '/' || r.model model,${completed} done,
 (${completed})/${day} date FROM requests r JOIN members m ON m.owner=r.owner
 WHERE r.started>=m.since AND ${completed}>=? AND ${completed}<? AND ${external} AND ${success})`;
const mix = `SELECT * FROM (WITH ${successful}, accounts AS (
 SELECT owner,count(*) calls,count(tokens) known,count(*) FILTER(WHERE managed) gyblos,
 count(tokens) FILTER(WHERE managed) networkKnown,sum(tokens) tokens,sum(tokens) FILTER(WHERE managed) networkTokens
 FROM (SELECT *,provider IN ('${PROVIDERS.GYBLOS}','${PROVIDERS.MANAGED}') managed,
 CASE WHEN input>=0 AND output>=0 THEN input+output END tokens FROM usage
 WHERE provider IN ('${PROVIDERS.GYBLOS}','${PROVIDERS.MANAGED}','${PROVIDERS.OPENAI}','${PROVIDERS.ANTHROPIC}','${PROVIDERS.OPENROUTER}'))
 GROUP BY owner), totals AS (
 SELECT count(*) accounts,sum(gyblos=0) byok,sum(gyblos>0 AND calls>gyblos) shared,sum(calls=gyblos) network,
 sum(calls) calls,sum(gyblos) gyblos,sum(known) known,sum(tokens) tokens,sum(networkTokens) networkTokens,
 min(sum(networkKnown>0),sum(known>networkKnown))>=${minimum} both FROM accounts
 HAVING min(sum(gyblos>0),sum(calls>gyblos))>=${minimum})
 SELECT accounts,CASE WHEN min(byok,shared,network)>=${minimum} THEN byok END byok,
 CASE WHEN min(byok,shared,network)>=${minimum} THEN shared END shared,
 CASE WHEN min(byok,shared,network)>=${minimum} THEN network END network,calls,gyblos,known,
 CASE WHEN both THEN tokens END tokens,CASE WHEN both THEN networkTokens END networkTokens FROM totals)`;
const sticky = `SELECT * FROM (WITH ${successful},summary AS (
 SELECT model,owner,min(date)<max(date) repeats FROM usage WHERE model IN (SELECT value FROM json_each(?)) GROUP BY model,owner)
 SELECT model,count(*) accounts,sum(repeats) returned FROM summary GROUP BY model
 HAVING count(*)>=${minimum} ORDER BY accounts DESC,model)`;
const bands = `SELECT * FROM (WITH ${successful},firsts AS (
 SELECT u.owner,u.date,t.first_text ttft,row_number() OVER(PARTITION BY u.owner ORDER BY u.done,u.id) position
 FROM usage u JOIN inference_timings t ON u.id=t.id WHERE t.version=? AND t.streamed=1 AND t.finalized=1 AND t.outcome=?
 AND t.first_text BETWEEN 0 AND t.duration AND u.date<?),
 grouped AS (SELECT f.owner,CASE WHEN f.ttft<${ANALYSIS.fast} THEN 'fast' WHEN f.ttft<${ANALYSIS.slow} THEN 'medium' ELSE 'slow' END band,
 EXISTS(SELECT 1 FROM usage u WHERE f.owner=u.owner AND f.date<u.date) returned FROM firsts f WHERE position=1)
 SELECT band,count(*) accounts,sum(returned) returned FROM grouped GROUP BY band HAVING count(*)>=${minimum} ORDER BY band)`;
const switching = `SELECT * FROM (WITH ${members}
 SELECT count(*) eligible,count(*) FILTER(WHERE p.network<p.byok+${month}) network,
 count(*) FILTER(WHERE p.managed<p.byok+${month} AND p.managed>=p.network) paid
 FROM product_paths p JOIN members m ON p.owner=m.owner
 WHERE m.since<=m.signup AND p.byok>=m.signup AND p.byok>=? AND p.byok<? AND (p.network IS NULL OR p.network>p.byok)
 HAVING count(*)>=${minimum})`;
const demand = `SELECT * FROM (WITH ${members}
 SELECT f.model,count(DISTINCT f.owner) accounts,sum(total) attempts FROM product_refusals f JOIN members m ON m.owner=f.owner
 WHERE first>=m.since AND day>=? AND day<? AND code=? AND (model=? OR model IN (SELECT value FROM json_each(?)))
 GROUP BY f.model HAVING count(DISTINCT f.owner)>=${minimum} ORDER BY attempts DESC,model)`;
export const capacity = `SELECT * FROM (WITH ${members}
 SELECT r.provider || '/' || r.model model,count(DISTINCT r.owner) accounts,count(*) attempts
 FROM requests r JOIN members m ON r.owner=m.owner WHERE r.started>=m.since AND r.started>=? AND r.started<?
 AND r.provider='${PROVIDERS.MANAGED}' AND r.status='${RESULT.ERROR}' AND r.code=${STATUS.BUSY} AND ${external}
 AND r.provider || '/' || r.model IN (SELECT value FROM json_each(?))
 AND NOT EXISTS(SELECT 1 FROM managed_calls c WHERE c.id=r.id)
 GROUP BY r.model HAVING count(DISTINCT r.owner)>=${minimum} ORDER BY attempts DESC,model)`;
export function rows(result?: D1Result) {
  if (!result?.results) throw Error('Report unavailable');
  return result.results;
}
function overview(result?: D1Result) {
  const group = rows(result);
  const timings = group.flatMap(({ kind, samples, p50, p95 }) =>
    kind ? [{ kind, accounts: samples, p50, p95 }] : [],
  );
  const record = group[0];
  if (!record) return { acquisition: null, first: timings };
  const {
    accounts,
    keys,
    activated,
    afterKey,
    returned,
    errorsBefore,
    unactivated,
  } = record;
  return {
    acquisition: {
      accounts,
      keys,
      activated,
      afterKey,
      returned,
      errorsBefore,
      unactivated,
    },
    first: timings,
  };
}
export async function friction(
  db: D1Database,
  settings: Settings,
  start: number,
  end: number,
) {
  const permitted = accounts(settings);
  if (
    settings.PRODUCT_ANALYTICS !== PRODUCT.enabled ||
    permitted.length < minimum
  )
    return null;
  const list = JSON.stringify(permitted);
  const models = JSON.stringify(knownModels(settings.ANALYTICS_MODELS));
  const mature = (query: string) =>
    db.prepare(query).bind(list, start - week, end - week);
  const [signup, keyUse, repeat, buckets, moved, missing, full, share] =
    await db.batch([
      mature(first),
      mature(keys),
      db.prepare(sticky).bind(list, start, end, models),
      db
        .prepare(bands)
        .bind(list, start, end, OBSERVATION.version, RESULT.OK, end / day - 1),
      db.prepare(switching).bind(list, start - month, end - month),
      db
        .prepare(demand)
        .bind(list, start, end, STATUS.MISSING, ANALYSIS.other, models),
      db.prepare(capacity).bind(list, start, end, models),
      db.prepare(mix).bind(list, start, end),
    ]);
  return {
    mix: rows(share)[0] ?? null,
    ...overview(signup),
    keys: rows(keyUse)[0] ?? null,
    models: rows(repeat),
    bands: rows(buckets),
    switching: rows(moved)[0] ?? null,
    demand: rows(missing),
    capacity: rows(full),
  };
}
