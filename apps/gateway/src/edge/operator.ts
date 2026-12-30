import type { D1Database, D1Row } from '@gyblos/worker/d1';
import { preparedReport, prepareReports } from '@gyblos/worker/prepared';
import { snapshot } from '@gyblos/worker/snapshot';

import {
  CREDIT_EVENT,
  FUNDING,
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PRODUCT,
  PROVIDERS,
  REPORT_MINIMUM,
  RESULT,
} from '../constants';
import { record } from '../contract';
import { attention, oauth, sessionSummary } from './attention';
import { compare } from './comparisons';
import { accounts } from './consent';
import { deliveryHealth } from './delivery-health';
import { economics, supply, validAmount } from './economy';
import { friction, type Settings } from './friction';
import { postedCredit } from './posted-credit';
import { settlementReport } from './settlement';
import { welcome } from './welcome';

const { TOPUP, HOLD, CAPTURE, RELEASE } = CREDIT_EVENT;
const money = `SELECT * FROM (WITH ledger AS (
 SELECT l.*,lag(l.available,1,0) OVER w cash,lag(l.held,1,0) OVER w pending,
 row_number() OVER (PARTITION BY l.owner ORDER BY l.seq DESC) n
 FROM credit_ledger l WHERE l.created<=? WINDOW w AS (PARTITION BY l.owner ORDER BY l.seq)
), checked AS (
 SELECT l.*,coalesce(${validAmount} AND typeof(l.available)='integer' AND typeof(l.held)='integer' AND l.available>=0 AND l.held>=0 AND
 l.available+l.held=l.cash+l.pending+CASE l.kind WHEN '${TOPUP}' THEN l.amount WHEN '${CAPTURE}' THEN -l.amount ELSE 0 END AND
 CASE l.kind WHEN '${TOPUP}' THEN l.held=l.pending AND ${postedCredit}
 WHEN '${HOLD}' THEN l.held=l.pending+l.amount AND l.operation='${HOLD}/'||l.ref
 WHEN '${RELEASE}' THEN l.held=l.pending-h.amount AND l.amount=h.amount AND l.operation='end/'||l.ref
 WHEN '${CAPTURE}' THEN l.held=l.pending-h.amount AND l.amount<=h.amount AND l.operation='end/'||l.ref
 ELSE 0 END,0) valid FROM ledger l LEFT JOIN credit_orders o ON l.kind='${TOPUP}' AND o.id=l.ref
 LEFT JOIN credit_ledger h ON h.operation='${HOLD}/'||l.ref AND h.owner=l.owner AND h.kind='${HOLD}' AND h.seq<l.seq AND h.created<=l.created
), owners AS (
 SELECT owner,count(*) FILTER(WHERE kind='${TOPUP}') orders,coalesce(sum(amount) FILTER(WHERE kind='${TOPUP}'),0) credited,
 coalesce(sum(amount) FILTER(WHERE kind='${CAPTURE}'),0) consumed,
 max(available) FILTER(WHERE n=1) available,max(held) FILTER(WHERE n=1) held,min(valid) valid
 FROM checked GROUP BY owner)
 SELECT sum(orders>0) payers,sum(orders) orders,sum(credited) credited,sum(consumed) consumed,sum(available) available,sum(held) held
 FROM owners HAVING sum(orders>0)>=? AND min(valid)=1 AND min(credited=consumed+available+held)=1)`;
function requestCount(condition: string) {
  const where = `FILTER(WHERE r.provider='${PROVIDERS.GYBLOS}' AND (${condition}))`;
  return `CASE WHEN count(DISTINCT r.owner) ${where} BETWEEN 1 AND ${REPORT_MINIMUM - 1}
 THEN NULL ELSE count(*) ${where} END`;
}
function withFunding({ free, welcome, unidentified, ...route }: D1Row): D1Row {
  if (
    route.provider !== PROVIDERS.GYBLOS ||
    typeof free !== 'number' ||
    typeof welcome !== 'number' ||
    typeof unidentified !== 'number' ||
    free + welcome + unidentified !== route.requests
  )
    return route;
  return { ...route, funding: { free, welcome, unknown: unidentified } };
}
const routes = `SELECT r.provider,count(*) requests,count(DISTINCT r.owner) accounts,
 count(*) FILTER(WHERE r.status=?) successes,count(*) FILTER(WHERE r.status=?) interrupted,
 count(*) FILTER(WHERE r.status=?) cancelled,
 count(*) FILTER(WHERE r.status=?) errors,
 ${requestCount(`r.funding='${FUNDING.FREE}'`)} free,
 ${requestCount(`r.funding='${FUNDING.WELCOME}'`)} welcome,
 ${requestCount('r.funding IS NULL')} unidentified,
 count(DISTINCT r.model) models,count(DISTINCT m.seller) sellers
 FROM requests r LEFT JOIN managed_calls m ON r.id=m.id AND r.owner=m.owner AND r.key_id=m.key_id
 WHERE r.started>=? AND r.started<? AND r.key_id<>? AND (r.provider<>? OR m.id IS NOT NULL)
 GROUP BY r.provider HAVING count(DISTINCT r.owner)>=? ORDER BY requests DESC`;
const backlog = `SELECT
 (SELECT count(*) FROM product_deliveries WHERE sent IS NULL AND occurred<=?)>0 lagging,
 (SELECT count(*) FROM product_removals WHERE requested<=?)>0 erasing`;
type Source = Settings & { DB: D1Database; REPORTS_ENABLED?: string };
function preparation(source: Source, now: number) {
  const db = source.DB;
  const policy = [
    source.PRODUCT_ANALYTICS,
    source.INFERENCE_METRICS,
    accounts(source),
    source.ANALYTICS_MODELS,
    supply(source),
  ];
  return {
    db,
    policy,
    day: LIMITS.day,
    week: LIMITS.week,
    through: now - (now % LIMITS.day),
    now,
    volume: db.prepare(
      'SELECT 1 FROM requests INDEXED BY expiry WHERE started>=? AND started<? LIMIT 1 OFFSET ?',
    ),
  };
}
export async function prepareGateway(source: Source, now: number) {
  if (source.REPORTS_ENABLED !== PRODUCT.enabled) return;
  const context = preparation(source, now);
  return prepareReports(
    context,
    () => dailyMetrics(source.DB, source, context.through),
    async (days, metrics) => ({
      ...(await historical(source.DB, source, context.through, days, metrics)),
      preparedAt: now,
    }),
  );
}
export async function gatewayReport(
  source: Source,
  now: number,
  days: number = LIMITS.week,
) {
  if (source.REPORTS_ENABLED !== PRODUCT.enabled) return null;
  const context = preparation(source, now);
  const totals = await preparedReport(context, days, () =>
    gatewayTotals(source.DB, now, days, source),
  );
  if (!record(totals)) return null;
  return {
    ...totals,
    ...(totals.preparedAt !== undefined &&
      (await current(source.DB, now, days, source))),
    asOf: now,
  };
}
export async function gatewayTotals(
  db: D1Database,
  now: number,
  days: number = LIMITS.week,
  settings: Settings & { REPORTS_ENABLED?: string } = {},
) {
  if (days !== LIMITS.week && days !== 2 * LIMITS.week)
    throw Error('Invalid period');
  const through = now - (now % LIMITS.day);
  return {
    ...(await historical(db, settings, through, days)),
    ...(await current(db, now, days, settings)),
  };
}
async function current(
  db: D1Database,
  now: number,
  days: number,
  settings: Settings & { REPORTS_ENABLED?: string },
) {
  const through = now - (now % LIMITS.day);
  const since = through - days * LIMITS.day;
  const read = async () =>
    (await db.prepare(money).bind(now, REPORT_MINIMUM).all()).results[0] ??
    null;
  const balance =
    settings.REPORTS_ENABLED === '1'
      ? await snapshot(
          db,
          now,
          ['payers', 'orders', 'credited', 'consumed', 'available', 'held'],
          read,
        ).catch(() => null)
      : { asOf: now, data: await read() };
  const [keys, logins, queue] = await db.batch([
    db
      .prepare(
        'SELECT issued,owners,revoked,active FROM gateway_key_totals WHERE owners>=?',
      )
      .bind(REPORT_MINIMUM),
    db
      .prepare(oauth)
      .bind(now - PRODUCT.flow, now - PRODUCT.flow, since, through),
    db.prepare(backlog).bind(now - OBSERVATION.hour, now - OBSERVATION.hour),
  ]);
  if (!keys?.results || !logins?.results || !queue?.results?.[0])
    throw Error('Report unavailable');
  const economy = await economics(db, settings, since, through, now);
  return {
    welcome: await welcome(db, settings, through),
    economics: economy,
    settlement: await settlementReport(db, settings, through, now).catch(
      () => null,
    ),
    days,
    logins: sessionSummary(logins.results[0]),
    ...(await attention(db, settings, since, through, now)),
    queue: {
      lagging: queue.results[0].lagging === 1,
      erasing: queue.results[0].erasing === 1,
    },
    money: balance?.data ?? null,
    ...(settings.REPORTS_ENABLED === '1' && {
      balanceAsOf: balance?.asOf ?? now,
    }),
    keys: keys.results[0] ?? null,
  };
}
async function dailyMetrics(
  db: D1Database,
  settings: Settings,
  through: number,
) {
  return {
    health: await deliveryHealth(db, settings, through).catch(() => null),
    comparison: await compare(db, settings, through),
  };
}
async function historical(
  db: D1Database,
  settings: Settings,
  through: number,
  days: number,
  metrics?: Awaited<ReturnType<typeof dailyMetrics>>,
) {
  const since = through - days * LIMITS.day;
  const usage = await db
    .prepare(routes)
    .bind(
      RESULT.OK,
      RESULT.INTERRUPTED,
      RESULT.CANCELLED,
      RESULT.ERROR,
      since,
      through,
      PLAYGROUND,
      PROVIDERS.MANAGED,
      REPORT_MINIMUM,
    )
    .all();
  if (!usage.results) throw Error('Report unavailable');
  return {
    ...(metrics ?? (await dailyMetrics(db, settings, through))),
    friction: await friction(db, settings, since, through),
    routes: usage.results.map(withFunding),
  };
}
