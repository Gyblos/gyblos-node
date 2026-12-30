import { z } from 'zod/mini';

import type { D1Database } from '@gyblos/worker/d1';

import {
  ANALYSIS,
  CREDIT_EVENT,
  CREDITS,
  LIMITS,
  METHODS,
  OBSERVATION,
  PLAYGROUND,
  PROVIDERS,
  RESULT,
  REVIEW_REASON,
  STATUS,
} from '../constants';
import { parseJson } from '../contract';
import { available, eligible } from './consent';
import { postedCredit, validCapture } from './posted-credit';
import { scope } from './product-sources';
import type { GatewayEnv, GatewayPorts, Principal } from './types';

const models = z
  .array(
    z
      .string()
      .check(
        z.maxLength(LIMITS.modelLen),
        z.regex(
          /^(gyblos|managed|openai|anthropic|openrouter)\/[A-Za-z0-9][A-Za-z0-9_.+:@/-]*$/u,
        ),
      ),
  )
  .check(z.maxLength(ANALYSIS.maxModels));
export function knownModels(value?: string) {
  const parsed = models.safeParse(parseJson(value ?? '[]'));
  return parsed.success ? parsed.data : [];
}
export function backgroundSignal(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  work: () => Promise<unknown>,
) {
  try {
    const wait = ports.waitUntil ?? ports.metrics?.waitUntil;
    if (!wait || !available(bindings)) return;
    wait(
      Promise.resolve()
        .then(work)
        .catch(() => undefined),
    );
  } catch {
    return;
  }
}
const permitted = `SELECT m.owner FROM product_members m JOIN user u ON m.owner=u.id WHERE ${scope} AND m.since<=?`;
export function checkoutSignal(
  bindings: GatewayEnv,
  id: string,
  reason: typeof ANALYSIS.failed | typeof ANALYSIS.expired,
  now: number,
) {
  return bindings.DB.prepare(
    `INSERT OR IGNORE INTO product_checkout(id,owner,reason,created)
 SELECT id,owner,?,? FROM credit_orders WHERE id=? AND owner IN (${permitted})`,
  )
    .bind(reason, now, id, bindings.ANALYTICS_ACCOUNTS ?? '[]', now)
    .run();
}
export function reviewSignal(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  intent: string,
  dispute: boolean,
) {
  const now = Date.now();
  backgroundSignal(bindings, ports, () =>
    bindings.DB.prepare(
      `INSERT OR IGNORE INTO product_reviews(id,owner,reason,created)
 SELECT o.id,o.owner,?,? FROM credit_reviews r JOIN credit_ledger l ON l.proof=r.proof AND r.owner=l.owner
 JOIN credit_orders o ON o.id=l.ref JOIN product_members p ON p.owner=o.owner
 WHERE r.proof=? AND o.method=? AND r.created>=p.since AND l.created>=p.since AND r.created<=? AND l.created<=?
 AND ${postedCredit} AND o.owner IN (${permitted})`,
    )
      .bind(
        dispute ? REVIEW_REASON.dispute : REVIEW_REASON.refund,
        now,
        METHODS.CARD + '/' + intent,
        METHODS.CARD,
        now,
        now,
        bindings.ANALYTICS_ACCOUNTS ?? '[]',
        now,
      )
      .run(),
  );
}
export function choiceSignal(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  id: string,
  alternate: boolean,
  now: number,
) {
  backgroundSignal(bindings, ports, () =>
    bindings.DB.prepare(
      `INSERT OR IGNORE INTO product_choices(id,owner,alternate,created)
 SELECT id,owner,?,? FROM managed_calls WHERE id=? AND owner IN (${permitted})`,
    )
      .bind(
        Number(alternate),
        now,
        id,
        bindings.ANALYTICS_ACCOUNTS ?? '[]',
        now,
      )
      .run(),
  );
}
export function refusalSignal(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  actor: Principal,
  code: number,
  requested?: string,
) {
  if (actor.keyId === PLAYGROUND) return;
  const now = Date.now();
  backgroundSignal(bindings, ports, async () => {
    if (!eligible(bindings, actor.account.id)) return;
    const managed = requested?.startsWith(PROVIDERS.MANAGED + '/');
    let model = '';
    if (code === STATUS.MISSING && managed && requested)
      model = knownModels(bindings.ANALYTICS_MODELS).includes(requested)
        ? requested
        : ANALYSIS.other;
    await bindings.DB.prepare(
      `INSERT INTO product_refusals(owner,day,code,model,first,total)
 SELECT owner,?,?,?,?,1 FROM product_members WHERE owner=? AND since<=?
 ON CONFLICT(owner,day,code,model) DO UPDATE SET first=min(first,excluded.first),total=total+1`,
    )
      .bind(now - (now % LIMITS.day), code, model, now, actor.owner, now)
      .run();
  });
}
const earliest = (field: string) =>
  `${field}=CASE WHEN ${field} IS NULL THEN excluded.${field} WHEN excluded.${field} IS NULL THEN ${field} ELSE min(${field},excluded.${field}) END`;
const statement = `INSERT INTO product_paths(owner,byok,network,managed)
 SELECT p.owner,min(r.started+r.latency) FILTER(WHERE r.provider IN (?,?,?)),
 min(r.started+r.latency) FILTER(WHERE r.provider IN (?,?)),
 min(r.started+r.latency) FILTER(WHERE r.provider=? AND EXISTS (
 SELECT 1 FROM managed_calls m JOIN credit_ledger l ON l.ref=m.id
 JOIN credit_ledger h ON h.operation='${CREDIT_EVENT.HOLD}/'||m.id
 WHERE m.id=r.id AND m.owner=r.owner AND m.key_id=r.key_id AND m.alias=r.model AND m.created=r.started
 AND l.kind=? AND l.amount>0 AND ${validCapture}))
 FROM product_members p JOIN requests r ON r.owner=p.owner
 WHERE p.since>=? AND r.started>=? AND r.started>=p.since AND r.status=? AND r.key_id<>? AND r.latency>=0 AND r.started+r.latency<=?
 AND p.owner IN (${permitted}) GROUP BY p.owner ON CONFLICT(owner) DO UPDATE SET ${['byok', 'network', 'managed'].map(earliest).join(',')}
 WHERE (excluded.byok IS NOT NULL AND (byok IS NULL OR byok>excluded.byok)) OR
 (excluded.network IS NOT NULL AND (network IS NULL OR network>excluded.network)) OR
 (excluded.managed IS NOT NULL AND (managed IS NULL OR managed>excluded.managed))`;
const cohortStart = (now: number) =>
  now - (now % LIMITS.day) - ANALYSIS.retention;
export function expireSignals(db: D1Database, now: number) {
  return [
    db
      .prepare(
        'DELETE FROM product_paths WHERE owner IN (SELECT owner FROM product_members WHERE since<?)',
      )
      .bind(cohortStart(now)),
    db
      .prepare('DELETE FROM product_coverage WHERE hour<?')
      .bind(now - ANALYSIS.retention),
    ...[
      ['product_choices', 'created'],
      ['product_activities', 'day'],
      ['product_reviews', 'created'],
      ['product_checkout', 'created'],
      ['product_refusals', 'day'],
    ].map(([table, field]) =>
      db
        .prepare(`DELETE FROM ${table} WHERE ${field}<?`)
        .bind(now - LIMITS.month * LIMITS.day),
    ),
  ];
}
export async function refreshSignals(
  bindings: GatewayEnv,
  accounts: string,
  now: number,
  from: number,
) {
  const db = bindings.DB;
  const { OPENROUTER, OPENAI, ANTHROPIC, GYBLOS, MANAGED } = PROVIDERS;
  await db.batch([
    db
      .prepare(statement)
      .bind(
        OPENROUTER,
        OPENAI,
        ANTHROPIC,
        GYBLOS,
        MANAGED,
        MANAGED,
        CREDIT_EVENT.CAPTURE,
        cohortStart(now),
        from,
        RESULT.OK,
        PLAYGROUND,
        now,
        accounts,
        now,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO product_coverage(hour,timings,orders) SELECT ?,?,?
 WHERE NOT EXISTS(SELECT 1 FROM product_deliveries WHERE sent IS NULL AND occurred<=?)`,
      )
      .bind(
        now - (now % OBSERVATION.hour),
        Number(bindings.INFERENCE_METRICS === OBSERVATION.enabled),
        Number(
          bindings.STRIPE_ENABLED === CREDITS.enabled &&
            bindings.CREDITS_ENABLED === CREDITS.enabled,
        ),
        now - OBSERVATION.hour,
      ),
  ]);
}
