import type { D1Database } from '@gyblos/worker/d1';

import {
  CREDITS,
  FUNDING,
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PROVIDERS,
  RESULT,
  type Funding,
  type Outcome,
  type Provider,
} from '../constants';
import type { Counts } from '../usage';
import { cachedInput, performanceFor } from './performance';
import { accountName, promotionSlots } from './shared';
import type { GatewayEnv, Principal } from './types';

export function day(now: number) {
  return now - (now % LIMITS.day);
}
export function requestHistoryStart(now: number) {
  return day(now) - (LIMITS.month - 1) * LIMITS.day;
}
export async function summary(bindings: GatewayEnv, actor: Principal) {
  const { DB } = bindings;
  const { owner, account } = actor;
  const now = Date.now();
  const today = day(now);
  const month = requestHistoryStart(now);
  const usageRows =
    ' FROM requests r LEFT JOIN managed_calls m ON m.id=r.id AND m.owner=r.owner AND m.key_id=r.key_id ';
  const measures =
    `SUM(${cachedInput}) AS cachedInputTokens, SUM(COALESCE(m.input,r.input)) FILTER (WHERE ${cachedInput} IS NOT NULL) AS cacheReportedInputTokens, COUNT(${cachedInput}) AS cacheReportedRequests, ` +
    'COUNT(*) AS total, SUM(status=?) AS success, SUM(COALESCE(m.input,r.input)) AS input, SUM(COALESCE(m.output,r.output)) AS output, COUNT(COALESCE(m.input,r.input)) AS metered, ROUND(AVG(latency) FILTER (WHERE status=?)) AS latency, ROUND(AVG(first_token) FILTER (WHERE status=?)) AS ttft';
  const successful = [RESULT.OK, RESULT.OK, RESULT.OK];
  const [keys, connections, recent, days, byModel, byKey, paid] =
    await DB.batch([
      DB.prepare(
        'SELECT k.id,k.name,k.created_at AS created,p.daily,p.external,p.managed,p.tail,p.revoked, (SELECT count(*) FROM requests r WHERE r.owner=k.reference_id AND r.key_id=k.id AND r.started>=?) AS used, (SELECT max(started) FROM requests r WHERE r.owner=k.reference_id AND r.key_id=k.id) AS lastUsed FROM apikey k JOIN key_policy p ON p.id=k.id WHERE k.reference_id=? AND (p.revoked IS NULL OR p.revoked>=?) ORDER BY p.revoked IS NULL DESC,k.created_at DESC LIMIT ?',
      ).bind(today, owner, month, LIMITS.history),
      DB.prepare(
        'SELECT provider,model,tail,updated FROM connections WHERE owner=? ORDER BY provider',
      ).bind(owner),
      DB.prepare(
        `SELECT r.id,r.key_id AS keyId,k.name,r.provider,r.model,r.funding,r.status,r.code,r.started,r.latency,r.first_token AS ttft,COALESCE(m.input,r.input) AS input,${cachedInput} AS cachedInputTokens,COALESCE(m.output,r.output) AS output,m.cost AS costMicros, CASE WHEN m.resolved IS NULL THEN COALESCE(m.ceiling,0) ELSE 0 END AS heldMicros` +
          usageRows +
          'LEFT JOIN apikey k ON k.id=r.key_id AND k.reference_id=r.owner WHERE r.owner=? AND r.started>=? ORDER BY r.started DESC LIMIT ?',
      ).bind(owner, month, LIMITS.history),
      DB.prepare(
        'SELECT CAST(started / ? AS INTEGER) * ? AS day, ' +
          measures +
          usageRows +
          'WHERE r.owner=? AND started>=? GROUP BY day ORDER BY day',
      ).bind(LIMITS.day, LIMITS.day, ...successful, owner, month),
      DB.prepare(
        'SELECT r.provider,r.model,' +
          measures +
          usageRows +
          'WHERE r.owner=? AND started>=? GROUP BY r.provider,r.model ORDER BY total DESC LIMIT ?',
      ).bind(...successful, owner, month, LIMITS.history),
      DB.prepare(
        'SELECT r.key_id AS keyId,k.name,p.tail,' +
          measures +
          usageRows +
          'LEFT JOIN apikey k ON k.id=r.key_id AND k.reference_id=r.owner LEFT JOIN key_policy p ON p.id=k.id WHERE r.owner=? AND r.started>=? GROUP BY r.key_id ORDER BY total DESC,r.key_id LIMIT ?',
      ).bind(...successful, owner, month, LIMITS.history),
      DB.prepare(
        'SELECT COUNT(*) AS total FROM requests WHERE owner=? AND started>=? AND provider=?',
      ).bind(owner, today, PROVIDERS.MANAGED),
    ]);
  return {
    ...(bindings.INFERENCE_METRICS === OBSERVATION.enabled && {
      performance: await performanceFor(bindings, owner, month, now).catch(
        () => null,
      ),
    }),
    login: account.login,
    ...('managedOnly' in account && { buyer: false }),
    ...('shared' in account && {
      shared: true,
      ...(promotionSlots(bindings).length && { promotions: true }),
    }),
    workspace: accountName(account),
    apiOrigin: bindings.API_ORIGIN,
    creditsEnabled: bindings.CREDITS_ENABLED === CREDITS.enabled,
    now,
    limit: LIMITS.accountDaily,
    paid: paid?.results?.[0]?.total ?? 0,
    keys: keys?.results ?? [],
    connections: connections?.results ?? [],
    recent: recent?.results ?? [],
    days: days?.results ?? [],
    byModel: byModel?.results ?? [],
    byKey: byKey?.results ?? [],
  };
}
export interface Entry {
  id: string;
  started: number;
  owner: string;
}
const enabledKey =
  '(?=? OR EXISTS (SELECT 1 FROM apikey k JOIN key_policy p ON k.id=p.id WHERE k.id=? AND k.reference_id=? AND k.enabled=1 AND p.revoked IS NULL))';
export function requestSlot(
  db: D1Database,
  actor: Principal,
  entry: Entry,
  provider: Provider,
  model: string,
  operation: string | null = null,
  funding: Funding | null = null,
) {
  const { owner, keyId, daily } = actor;
  const { id, started } = entry;
  const today = day(started);
  return db
    .prepare(
      'INSERT INTO requests (id,owner,key_id,provider,model,status,started,byok_operation,funding) SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM managed_calls WHERE operation=?) AND (SELECT COUNT(*) FROM requests WHERE owner=? AND started>=? AND (provider=?)=?)<? AND (?=? OR (SELECT COUNT(*) FROM requests WHERE owner=? AND key_id=? AND started>=?)<?) AND (SELECT COUNT(*) FROM requests WHERE owner=? AND started>=? AND status=?)<? AND ' +
        enabledKey +
        ' ON CONFLICT(byok_operation) WHERE byok_operation IS NOT NULL DO NOTHING',
    )
    .bind(
      id,
      owner,
      keyId,
      provider,
      model,
      RESULT.RUNNING,
      started,
      provider === PROVIDERS.MANAGED ? null : operation,
      provider === PROVIDERS.MANAGED ? FUNDING.CREDITS : funding,
      provider === PROVIDERS.MANAGED ? operation : null,
      owner,
      today,
      PROVIDERS.MANAGED,
      Number(provider === PROVIDERS.MANAGED),
      LIMITS.accountDaily,
      keyId,
      PLAYGROUND,
      owner,
      keyId,
      today,
      daily,
      owner,
      started - LIMITS.cliTimeout,
      RESULT.RUNNING,
      LIMITS.parallel,
      keyId,
      PLAYGROUND,
      keyId,
      owner,
    );
}
export function byokRequest(
  db: D1Database,
  { owner, keyId }: Principal,
  operation: string,
) {
  return db
    .prepare(
      'SELECT id FROM requests WHERE owner=? AND key_id=? AND byok_operation=? AND ' +
        enabledKey,
    )
    .bind(owner, keyId, operation, keyId, PLAYGROUND, keyId, owner);
}
export async function finish(
  db: D1Database,
  entry: Entry,
  status: Outcome,
  code: number,
  tokens: Counts | null,
  firstToken: number | null = null,
) {
  const write = await db
    .prepare(
      'UPDATE requests SET status=?,code=?,latency=?,input=?,cached_input=?,output=?,first_token=? WHERE owner=? AND id=? AND status=?',
    )
    .bind(
      status,
      code,
      Math.max(0, Date.now() - entry.started),
      tokens?.input ?? null,
      tokens?.cachedInputTokens ?? null,
      tokens?.output ?? null,
      firstToken,
      entry.owner,
      entry.id,
      RESULT.RUNNING,
    )
    .run();
  return write.meta.changes === 1;
}
export async function expire(db: D1Database, now: number) {
  const stale = now - LIMITS.cliTimeout;
  const month = requestHistoryStart(now);
  const oldest = day(now) - (LIMITS.cohortDays - 1) * LIMITS.day;
  await db.batch([
    db
      .prepare('UPDATE requests SET status=? WHERE status=? AND started<?')
      .bind(RESULT.INTERRUPTED, RESULT.RUNNING, stale),
    db
      .prepare(
        `INSERT INTO gateway_cohorts (signup_day,activity_day,active_owners,successful_requests)
       SELECT (u.created_at / ?) * ?, (r.started / ?) * ?,
         COUNT(DISTINCT r.owner) FILTER (WHERE r.status=?),
         COUNT(*) FILTER (WHERE r.status=?)
       FROM requests r JOIN user u ON u.id=r.owner
       WHERE r.started>=? AND r.started<? AND r.key_id<>?
       GROUP BY 1,2`,
      )
      .bind(
        LIMITS.day,
        LIMITS.day,
        LIMITS.day,
        LIMITS.day,
        RESULT.OK,
        RESULT.OK,
        oldest,
        month,
        PLAYGROUND,
      ),
    db.prepare('DELETE FROM gateway_cohorts WHERE activity_day<?').bind(oldest),
    db.prepare('DELETE FROM requests WHERE started<?').bind(month),
    db.prepare('DELETE FROM session WHERE expires_at<=?').bind(now),
    db.prepare('DELETE FROM verification WHERE expires_at<=?').bind(now),
    db
      .prepare(
        'DELETE FROM apikey WHERE id IN (SELECT id FROM key_policy WHERE revoked<?) OR (created_at<? AND NOT EXISTS (SELECT 1 FROM key_policy p WHERE p.id=apikey.id))',
      )
      .bind(month, stale),
  ]);
}
