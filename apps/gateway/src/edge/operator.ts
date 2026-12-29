import type { D1Database } from '@gyblos/worker/d1';
import { snapshot } from '@gyblos/worker/snapshot';

import {
  CREDIT_EVENT,
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PROVIDERS,
  REPORT_MINIMUM,
  RESULT,
} from '../constants';
import { compare } from './comparisons';
import { economics } from './economy';
import { friction, type Settings } from './friction';
import { postedCredit } from './posted-credit';
import { welcome } from './welcome';

const { TOPUP, HOLD, CAPTURE, RELEASE } = CREDIT_EVENT;
const money = `SELECT * FROM (WITH ledger AS (
 SELECT l.*,lag(l.available,1,0) OVER w cash,lag(l.held,1,0) OVER w pending,
 row_number() OVER (PARTITION BY l.owner ORDER BY l.seq DESC) n
 FROM credit_ledger l WHERE l.created<=? WINDOW w AS (PARTITION BY l.owner ORDER BY l.seq)
), checked AS (
 SELECT l.*,coalesce(l.amount>=0 AND l.available>=0 AND l.held>=0 AND
 l.available+l.held=l.cash+l.pending+CASE l.kind WHEN '${TOPUP}' THEN l.amount WHEN '${CAPTURE}' THEN -l.amount ELSE 0 END AND
 CASE l.kind WHEN '${TOPUP}' THEN l.held=l.pending AND ${postedCredit}
 WHEN '${HOLD}' THEN l.held=l.pending+l.amount AND l.operation='${HOLD}/'||l.ref
 WHEN '${RELEASE}' THEN l.held=l.pending-h.amount AND l.amount=h.amount AND l.operation='end/'||l.ref
 WHEN '${CAPTURE}' THEN l.held=l.pending-h.amount AND l.amount<=h.amount AND l.operation='end/'||l.ref
 ELSE 0 END,0) valid FROM ledger l LEFT JOIN credit_orders o ON l.kind='${TOPUP}' AND o.id=l.ref
 LEFT JOIN credit_ledger h ON h.operation='${HOLD}/'||l.ref AND h.owner=l.owner AND h.kind='${HOLD}' AND h.seq<l.seq
), owners AS (
 SELECT owner,count(*) FILTER(WHERE kind='${TOPUP}') orders,coalesce(sum(amount) FILTER(WHERE kind='${TOPUP}'),0) credited,
 coalesce(sum(amount) FILTER(WHERE kind='${CAPTURE}'),0) consumed,
 max(available) FILTER(WHERE n=1) available,max(held) FILTER(WHERE n=1) held,min(valid) valid
 FROM checked GROUP BY owner)
 SELECT sum(orders>0) payers,sum(orders) orders,sum(credited) credited,sum(consumed) consumed,sum(available) available,sum(held) held
 FROM owners HAVING sum(orders>0)>=? AND min(valid)=1 AND min(credited=consumed+available+held)=1)`;
const routes = `SELECT r.provider,count(*) requests,count(DISTINCT r.owner) accounts,
 count(*) FILTER(WHERE r.status=?) successes,count(*) FILTER(WHERE r.status=?) interrupted,
 count(*) FILTER(WHERE r.status=?) cancelled,
 count(*) FILTER(WHERE r.status=?) errors,
 count(DISTINCT r.model) models,count(DISTINCT m.seller) sellers
 FROM requests r LEFT JOIN managed_calls m ON r.id=m.id AND r.owner=m.owner AND r.key_id=m.key_id
 WHERE r.started>=? AND r.started<? AND r.key_id<>? AND (r.provider<>? OR m.id IS NOT NULL)
 GROUP BY r.provider HAVING count(DISTINCT r.owner)>=? ORDER BY requests DESC`;
const oauth = `SELECT count(*) attempts,count(l.completed) completed,count(DISTINCT v.person) FILTER (WHERE l.completed IS NOT NULL) accounts,
 sum(l.registered=1) registered
 FROM product_logins l JOIN product_visits v ON v.visit=l.visit
 WHERE l.started>=? AND l.started<? HAVING count(DISTINCT v.person) FILTER (WHERE l.completed IS NOT NULL)>=?`;
const backlog = `SELECT
 (SELECT count(*) FROM product_deliveries WHERE sent IS NULL AND occurred<=?)>0 lagging,
 (SELECT count(*) FROM product_removals WHERE requested<=?)>0 erasing`;
export async function gatewayTotals(
  db: D1Database,
  now: number,
  days: number = LIMITS.week,
  settings: Settings & { REPORTS_ENABLED?: string } = {},
) {
  if (days !== LIMITS.week && days !== 2 * LIMITS.week)
    throw Error('Invalid period');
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
  const [keys, usage, logins, queue] = await db.batch([
    db
      .prepare(
        'SELECT issued,owners,revoked,active FROM gateway_key_totals WHERE owners>=?',
      )
      .bind(REPORT_MINIMUM),
    db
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
      ),
    db.prepare(oauth).bind(since, through, REPORT_MINIMUM),
    db.prepare(backlog).bind(now - OBSERVATION.hour, now - OBSERVATION.hour),
  ]);
  if (
    !keys?.results ||
    !usage?.results ||
    !logins?.results ||
    !queue?.results?.[0]
  )
    throw Error('Report unavailable');
  return {
    welcome: await welcome(db, settings, through),
    comparison: await compare(db, settings, through),
    economics: await economics(db, settings, since, through, now),
    friction: await friction(db, settings, since, through),
    days,
    logins: logins.results[0] ?? null,
    queue: {
      lagging: queue.results[0].lagging === 1,
      erasing: queue.results[0].erasing === 1,
    },
    money: balance?.data ?? null,
    ...(settings.REPORTS_ENABLED === '1' && {
      balanceAsOf: balance?.asOf ?? now,
    }),
    keys: keys.results[0] ?? null,
    routes: usage.results,
  };
}
