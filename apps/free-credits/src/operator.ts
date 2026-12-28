import type { D1Database } from '@gyblos/worker/d1';

import { REPORT_MINIMUM } from './constants';

export async function grantTotals(db: D1Database, now: number) {
  const result = await db
    .prepare(
      `SELECT budget,reserved,consumed,remaining-expired spendable,expired FROM credit_usage_totals
 CROSS JOIN (SELECT count(DISTINCT buyer) buyers,coalesce(sum(remaining_usd_micros) FILTER(WHERE expires_at<=?),0) expired FROM credit_grants)
 WHERE buyers>=? AND budget=remaining+reserved+consumed`,
    )
    .bind(now, REPORT_MINIMUM)
    .all();
  return result.results[0] ?? null;
}
