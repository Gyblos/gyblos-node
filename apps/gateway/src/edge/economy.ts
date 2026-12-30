import { z } from 'zod/mini';

import type { D1Database, D1Row } from '@gyblos/worker/d1';

import {
  ANALYSIS,
  CREDIT_EVENT,
  MANAGED_POLICY,
  PRODUCT,
  PROVIDERS,
  REPORT_MINIMUM,
} from '../constants';
import { parseJson } from '../contract';
import { accounts } from './consent';
import { rows, type Settings } from './friction';
import { scope } from './product-sources';
import { knownModels } from './signals';

const node = z.string().check(z.regex(/^[a-f0-9]{64}$/u));
const label = z.string().check(z.regex(/^seller-[0-9]{2,4}$/u));
const route = z.strictObject({
  seller: node,
  label,
  provider: z.string().check(z.regex(/^provider-[0-9]{2,4}$/u)),
  buyer: z.string().check(z.regex(/^buyer-[0-9]{2,4}$/u)),
});
const names = z.array(route).check(
  z.maxLength(MANAGED_POLICY.maxSellers),
  z.refine(
    (items) =>
      new Set(items.map((item) => item.label)).size === items.length &&
      new Set(items.map((item) => item.seller)).size === items.length,
  ),
);
const capacities = z
  .array(
    z.object({
      seller: node,
      capacity: z.optional(
        z.int().check(z.positive(), z.lte(MANAGED_POLICY.maxParallel)),
      ),
    }),
  )
  .check(z.maxLength(MANAGED_POLICY.maxSellers));
export function supply(settings: Settings) {
  const routes = names.safeParse(parseJson(settings.ANALYTICS_SUPPLY ?? '[]'));
  const deployed = capacities.safeParse(
    parseJson(settings.MANAGED_BUYERS ?? '[]'),
  );
  if (!routes.success) return [];
  const capacitiesById = new Map<string, number>();
  if (deployed.success)
    for (const row of deployed.data) {
      if (capacitiesById.has(row.seller)) return [];
      capacitiesById.set(row.seller, row.capacity ?? 1);
    }
  return routes.data.map((row) => ({
    ...row,
    slots: capacitiesById.get(row.seller) ?? null,
  }));
}
const amount = z.int().check(z.nonnegative());
const statement = z.strictObject({
  asOf: amount,
  complete: z.literal(true),
  asset: z.literal('USDC'),
  channels: z
    .array(
      z.strictObject({
        id: z.uuidv4(),
        seller: label,
        open: z.boolean(),
        deposit: amount,
        claimed: amount,
        refunded: amount,
      }),
    )
    .check(z.maxLength(MANAGED_POLICY.maxSellers * MANAGED_POLICY.maxParallel)),
});
function capital(input: string | undefined, now: number, usage: D1Row[]) {
  if (!input) return null;
  const report = statement.safeParse(parseJson(input));
  if (!report.success) return null;
  const { asOf, channels } = report.data;
  if (asOf > now || asOf < now - ANALYSIS.maxAge || usage.length === 0)
    return null;
  const sellers = new Set(usage.map((row) => row.label));
  const ids = new Set<string>();
  let locked = 0;
  let open = 0;
  for (const row of channels) {
    const id = row.id.toLowerCase();
    if (!sellers.has(row.seller) || ids.has(id)) return null;
    ids.add(id);
    const balance = row.deposit - row.claimed - row.refunded;
    if (balance < 0 || (!row.open && balance !== 0)) return null;
    if (row.open) open++;
    locked += balance;
    if (!Number.isSafeInteger(locked)) return null;
  }
  return { asOf, locked, open };
}

const minimum = REPORT_MINIMUM;
export const mapping = `mapping AS (
 SELECT json_extract(value,'$.seller') node,json_extract(value,'$.label') label,
 json_extract(value,'$.provider') provider,json_extract(value,'$.buyer') buyer,
 json_extract(value,'$.slots') slots FROM json_each(?))`;
function atomic(field: string) {
  return `(m.${field} IS NOT NULL AND CAST(m.${field} AS INTEGER) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
 AND CAST(CAST(m.${field} AS INTEGER) AS TEXT)=m.${field})`;
}
export const validAmount = `typeof(l.amount)='integer' AND l.amount BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}`;
const measured = `${validAmount} AND ${atomic('approved')}`;
export const paidCapture = `(${measured} AND l.amount>0 AND CAST(m.approved AS INTEGER)>0)`;
const valid = `${measured} AND (l.amount=0)=(m.approved='0')
 AND typeof(h.amount)='integer' AND h.amount<=${Number.MAX_SAFE_INTEGER}
 AND h.created=m.created AND h.created<=l.created AND h.seq<l.seq
 AND m.resolved=l.created AND m.cost=l.amount AND m.owner=l.owner AND m.ceiling>=l.amount
 AND l.operation='end/' || m.id AND h.ref=m.id AND h.owner=m.owner AND h.kind='${CREDIT_EVENT.HOLD}' AND h.amount=m.ceiling
 AND ${atomic('cumulative')} AND ${atomic('deposit')}
 AND CAST(m.approved AS INTEGER)<=CAST(m.cumulative AS INTEGER) AND CAST(m.cumulative AS INTEGER)<=CAST(m.deposit AS INTEGER)`;
const captures = `WITH ${mapping}, records AS (
 SELECT l.owner,l.ref,l.amount revenue,CAST(m.approved AS INTEGER) approved,${paidCapture} paid,coalesce(${valid},0) valid,
 '${PROVIDERS.MANAGED}/' || m.alias model,s.label,s.provider,s.buyer
 FROM credit_ledger l LEFT JOIN managed_calls m ON m.id=l.ref
 LEFT JOIN credit_ledger h ON h.operation='${CREDIT_EVENT.HOLD}/' || m.id
 LEFT JOIN mapping s ON s.node=m.seller
 WHERE l.kind='${CREDIT_EVENT.CAPTURE}' AND l.created>=? AND l.created<?)`;
export const financialGroups = `SELECT * FROM (${captures}, grouped AS (
 SELECT 'model' dimension,model name,* FROM records WHERE model IN (SELECT value FROM json_each(?))
 UNION ALL SELECT 'seller',label,* FROM records WHERE label IS NOT NULL
 UNION ALL SELECT 'provider',provider,* FROM records WHERE provider IS NOT NULL
 UNION ALL SELECT 'buyer',buyer,* FROM records WHERE buyer IS NOT NULL)
 SELECT dimension,name label,count(DISTINCT owner) accounts,count(*) calls,
 sum(revenue) revenue,sum(approved) approved,sum(revenue-approved) spread
 FROM grouped WHERE paid GROUP BY dimension,name HAVING count(DISTINCT owner)>=${minimum} AND min(valid)=1 AND count(DISTINCT ref)=count(*)
 ORDER BY dimension,name)`;
const alternatives = `SELECT * FROM (${captures}
 SELECT count(*) calls,count(DISTINCT r.owner) accounts,sum(revenue) revenue,sum(approved) approved
 FROM records r JOIN product_choices c ON c.id=r.ref AND c.owner=r.owner JOIN user u ON u.id=r.owner
 WHERE r.paid AND c.alternate=1 AND ${scope}
 HAVING count(DISTINCT r.owner)>=${minimum} AND min(valid)=1 AND count(DISTINCT r.ref)=count(*))`;
export const discrepancy = `SELECT * FROM (${captures}
 SELECT EXISTS(SELECT 1 FROM records WHERE valid=0) OR EXISTS (
 SELECT 1 FROM managed_calls m WHERE m.resolved>=? AND m.resolved<? AND m.approved IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM records r WHERE r.ref=m.id AND r.owner=m.owner)
 ) broken)`;
const occupancy = `SELECT * FROM (WITH ${mapping},duration AS (SELECT ? start,? finish)
 SELECT s.label,s.slots,count(DISTINCT m.owner) accounts,count(*) calls,
 sum(min(coalesce(m.resolved,d.finish),d.finish)-max(m.created,d.start)) busy
 FROM managed_calls m JOIN mapping s ON m.seller=s.node CROSS JOIN duration d
 WHERE m.created<d.finish AND (m.resolved IS NULL OR m.resolved>d.start) AND s.slots IS NOT NULL
 GROUP BY s.label HAVING count(DISTINCT m.owner)>=${minimum} AND min(m.resolved IS NULL OR m.resolved>=m.created)=1 ORDER BY s.label)`;
export async function economics(
  db: D1Database,
  settings: Settings,
  start: number,
  end: number,
  now: number,
) {
  const mapping = JSON.stringify(supply(settings));
  const list = JSON.stringify(
    settings.PRODUCT_ANALYTICS === PRODUCT.enabled ? accounts(settings) : [],
  );
  const allowed = JSON.stringify(knownModels(settings.ANALYTICS_MODELS));
  const [groups, alternate, usage, discrepancyRows] = await db.batch([
    db.prepare(financialGroups).bind(mapping, start, end, allowed),
    db.prepare(alternatives).bind(mapping, start, end, list),
    db.prepare(occupancy).bind(mapping, start, end),
    db.prepare(discrepancy).bind(mapping, start, end, start, end),
  ]);
  const mismatch = rows(discrepancyRows)[0]?.broken !== 0;
  return {
    groups: mismatch ? [] : rows(groups),
    alternates: mismatch ? null : (rows(alternate)[0] ?? null),
    occupancy: rows(usage),
    capital: capital(settings.CHANNEL_SNAPSHOT, now, rows(usage)),
    mismatch,
  };
}
