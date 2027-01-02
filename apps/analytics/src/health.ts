import { AUDIT, deliverySummary } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { COHORT } from './constants';

const day = COHORT.day;
const query = `SELECT owner,name,count(*) total,min(occurred) first,max(occurred) last,sum(occurred % ${day}) offset,
 min(operation) low,max(operation) high,sum(replays) countA,sum(received-occurred>=${AUDIT.late}) countB FROM analytics_facts INDEXED BY facts_window
 WHERE occurred>=? AND occurred<? AND name IN (${AUDIT.facts.map(() => '?').join(',')})
 GROUP BY owner,name ORDER BY owner,name LIMIT ?`;

export async function receiverHealth(db: D1Database, through: number) {
  const { results } = await db
    .prepare(query)
    .bind(through - day, through, ...AUDIT.facts, AUDIT.groups + 1)
    .all();
  const summary = await deliverySummary(results, through, COHORT.minimum);
  if (!summary) return null;
  const { countA: duplicates, countB: late, ...volume } = summary;
  return { ...volume, duplicates, late };
}
