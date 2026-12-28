import type { D1Database } from '@gyblos/worker/d1';

import {
  CREDIT_EVENT,
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PROVIDERS,
  REPORT_MINIMUM,
  RESULT,
} from '../constants';

const money = `SELECT payers,orders,credited,consumed,available,held FROM (
 SELECT count(DISTINCT owner) FILTER (WHERE kind=?) payers,
 count(DISTINCT ref) FILTER (WHERE kind=?) orders,
 count(*) FILTER (WHERE kind=?) posted,
 coalesce(sum(amount) FILTER (WHERE kind=?),0) credited,
 coalesce(sum(amount) FILTER (WHERE kind=?),0) consumed
 FROM credit_ledger WHERE created<=?
) CROSS JOIN (
 SELECT sum(available) available,sum(held) held FROM credit_ledger
 WHERE seq IN (SELECT max(seq) FROM credit_ledger WHERE created<=? GROUP BY owner)
) WHERE payers>=? AND orders=posted AND credited=consumed+available+held`;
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
) {
  if (days !== LIMITS.week && days !== 2 * LIMITS.week)
    throw Error('Invalid period');
  const through = now - (now % LIMITS.day);
  const { TOPUP, CAPTURE } = CREDIT_EVENT;
  const since = through - days * LIMITS.day;
  const [balance, keys, usage, logins, queue] = await db.batch([
    db
      .prepare(money)
      .bind(TOPUP, TOPUP, TOPUP, TOPUP, CAPTURE, now, now, REPORT_MINIMUM),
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
    !balance?.results ||
    !keys?.results ||
    !usage?.results ||
    !logins?.results ||
    !queue?.results?.[0]
  )
    throw Error('Report unavailable');
  return {
    days,
    logins: logins.results[0] ?? null,
    queue: {
      lagging: queue.results[0].lagging === 1,
      erasing: queue.results[0].erasing === 1,
    },
    money: balance.results[0] ?? null,
    keys: keys.results[0] ?? null,
    routes: usage.results,
  };
}
