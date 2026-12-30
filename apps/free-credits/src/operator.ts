import type { D1Database } from '@gyblos/worker/d1';
import { snapshot } from '@gyblos/worker/snapshot';

import { CREDIT_RESERVATION_STATES, REPORT_MINIMUM } from './constants';
import { validGrant } from './report-validity';

const { RESERVED } = CREDIT_RESERVATION_STATES;
const totals = `SELECT budget,reserved,consumed,remaining-expired spendable,expired FROM credit_usage_totals
 CROSS JOIN (SELECT count(*) grants,coalesce(sum(remaining_usd_micros) FILTER(WHERE expires_at<=?),0) expired,
 min(valid=1 AND budget_usd_micros=remaining_usd_micros+usage) balanced
 FROM (SELECT g.expires_at,g.budget_usd_micros,g.remaining_usd_micros,
 coalesce(sum(CASE WHEN r.state='${RESERVED}' THEN r.reserved_usd_micros ELSE r.actual_usd_micros END),0) usage,
 ${validGrant} valid FROM credit_grants g LEFT JOIN credit_reservations r ON r.grant_id=g.id GROUP BY g.id))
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
