import { AUDIT, deliverySummary } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { ANALYSIS, LIMITS, PRODUCT, REPORT_MINIMUM } from '../constants';
import { accounts } from './consent';
import type { Settings } from './friction';
import { scope, sources, usage } from './product-sources';

const committed = sources
  .filter(([name]) => AUDIT.facts.some((kind) => kind === name))
  .map(
    ([name, join, source, at, condition]) =>
      `SELECT m.person owner,'${name}' name,${source} source,${at} occurred FROM product_members m JOIN user u ON u.id=m.owner ${join}
 WHERE ${scope} AND ${condition} AND ${at}>=m.since AND ${at}>=? AND ${at}<?`,
  );
const calls = `SELECT m.person owner,${usage.name} name,r.id source,${usage.time} occurred
 FROM product_members m JOIN user u ON u.id=m.owner JOIN requests r ON r.owner=m.owner
 WHERE ${scope} AND ${usage.valid} AND ${usage.time}>=? AND ${usage.time}<?`;
const volume = `SELECT e.owner owner,e.name name,count(*) total,min(e.occurred) first,max(e.occurred) last,
 sum(e.occurred % ${LIMITS.day}) offset,min(d.operation) low,max(d.operation) high,count(d.operation) countA,count(d.sent) countB
 FROM (WITH changes AS (${committed.join(' UNION ALL ')}) SELECT * FROM changes UNION ALL ${calls}) e LEFT JOIN product_deliveries d
 ON d.person=e.owner AND d.name=e.name AND d.source=e.source AND d.occurred=e.occurred
 GROUP BY e.owner,e.name ORDER BY e.owner,e.name LIMIT ?`;

export async function deliveryHealth(
  db: D1Database,
  settings: Settings,
  through: number,
) {
  const list = accounts(settings);
  if (settings.PRODUCT_ANALYTICS !== PRODUCT.enabled || !list.length)
    return null;
  const args = [JSON.stringify(list), through - LIMITS.day, through];
  const [status, groups] = await db.batch([
    db.prepare('SELECT scanned,gap FROM product_progress WHERE id=1'),
    db
      .prepare(volume)
      .bind(...committed.flatMap(() => args), ...args, AUDIT.groups + 1),
  ]);
  const scan = status?.results?.[0];
  const digest = await deliverySummary(
    groups?.results,
    through,
    REPORT_MINIMUM,
  );
  const { countA: staged, countB: acknowledged, ...rest } = digest ?? {};
  return {
    scanned: scan?.scanned ?? null,
    gap:
      typeof scan?.gap === 'number' && scan.gap >= through - ANALYSIS.retention
        ? scan.gap
        : null,
    volume: digest ? { ...rest, staged, acknowledged } : null,
  };
}
