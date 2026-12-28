import type { D1Database } from '@gyblos/worker/d1';

import {
  CREDIT_EVENT,
  LIMITS,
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
export async function gatewayTotals(db: D1Database, now: number) {
  const through = now - (now % LIMITS.day);
  const { TOPUP, CAPTURE } = CREDIT_EVENT;
  const [balance, keys, usage] = await db.batch([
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
        through - LIMITS.week * LIMITS.day,
        through,
        PLAYGROUND,
        PROVIDERS.MANAGED,
        REPORT_MINIMUM,
      ),
  ]);
  if (!balance?.results || !keys?.results || !usage?.results)
    throw Error('Report unavailable');
  return {
    money: balance.results[0] ?? null,
    keys: keys.results[0] ?? null,
    routes: usage.results,
  };
}
