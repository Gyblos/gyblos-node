import type { D1Database } from '@gyblos/worker/d1';
import { snapshot } from '@gyblos/worker/snapshot';

import { CREDIT_RESERVATION_STATES, REPORT_MINIMUM } from './constants';

const { RESERVED, REPORTED } = CREDIT_RESERVATION_STATES;
const totals = `SELECT budget,reserved,consumed,remaining-expired spendable,expired FROM credit_usage_totals
 CROSS JOIN (SELECT count(*) grants,coalesce(sum(remaining_usd_micros) FILTER(WHERE expires_at<=?),0) expired,
 min(remaining_usd_micros>=0 AND budget_usd_micros>0 AND budget_usd_micros=remaining_usd_micros+coalesce(usage,0)
 AND coalesce(valid,1)=1) balanced FROM credit_grants g
 LEFT JOIN (SELECT grant_id,sum(CASE WHEN state='${RESERVED}' THEN reserved_usd_micros ELSE actual_usd_micros END) usage,
 min(coalesce(reserved_usd_micros>=0 AND ((state='${RESERVED}' AND actual_usd_micros IS NULL)
 OR (state='${REPORTED}' AND actual_usd_micros BETWEEN 0 AND reserved_usd_micros)),0)) valid
 FROM credit_reservations GROUP BY grant_id) u ON u.grant_id=g.id)
 CROSS JOIN (SELECT count(DISTINCT github_user_id) accounts,count(DISTINCT grant_id) claimed FROM credit_claims)
 WHERE accounts>=? AND accounts=grants AND claimed=grants AND balanced=1 AND budget=remaining+reserved+consumed`;
export async function grantTotals(db: D1Database, now: number) {
  const result = await db.prepare(totals).bind(now, REPORT_MINIMUM).all();
  return result.results[0] ?? null;
}
export { grantConversion } from './attribution';

export async function grantReport(db: D1Database, now: number) {
  const { asOf, data } = await snapshot(
    db,
    now,
    ['budget', 'reserved', 'consumed', 'spendable', 'expired'],
    () => grantTotals(db, now),
  );
  return data ? { asOf, ...data } : null;
}
