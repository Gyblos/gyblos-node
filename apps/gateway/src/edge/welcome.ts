import { z } from 'zod/mini';

import {
  ATTRIBUTION,
  matchFor,
  type Audience,
} from '@gyblos/worker/attribution';
import type { D1Database } from '@gyblos/worker/d1';

import { LIMITS, PRODUCT } from '../constants';
import { accounts } from './consent';
import type { Settings } from './friction';
import { postedCredit } from './posted-credit';

const { capacity, minimum } = ATTRIBUTION;
const time = z.int().check(z.nonnegative());
const members = z.int().check(z.gte(minimum), z.lte(capacity));
const result = z
  .strictObject({
    subsidy: z.nullable(
      z
        .strictObject({ accounts: members, activated: members, reported: time })
        .check(z.refine((row) => row.activated <= row.accounts)),
    ),
    exhaustion: z.nullable(
      z
        .strictObject({
          eligible: members,
          prior: time,
          converted: time,
          p50: z.nullable(time),
          p95: z.nullable(time),
        })
        .check(
          z.refine(
            (row) =>
              row.prior + row.converted <= row.eligible &&
              (row.converted < minimum
                ? row.p50 === null && row.p95 === null
                : row.p50 !== null &&
                  row.p95 !== null &&
                  row.p50 <= row.p95 &&
                  row.p95 < ATTRIBUTION.conversion * LIMITS.day),
          ),
        ),
    ),
  })
  .check(z.refine((data) => !!(data.exhaustion || data.subsidy)));

const audience = `SELECT u.name account,u.created_at signup,coalesce(min(p.byok,p.network),p.byok,p.network) first,
 (SELECT min(l.created) FROM credit_ledger l JOIN credit_orders o ON o.owner=l.owner AND o.id=l.ref
 WHERE l.owner=m.owner AND ${postedCredit} AND o.created>=u.created_at AND l.created<?) paid
 FROM product_members m JOIN user u ON u.id=m.owner LEFT JOIN product_paths p ON p.owner=m.owner
 WHERE m.since>=? AND m.since<=u.created_at AND u.created_at>=? AND u.created_at<?
 AND u.email='github-'||u.name||'@accounts.invalid' AND u.name IN (SELECT value FROM json_each(?)) LIMIT ?`;
const identity = z.strictObject({
  account: z.string().check(z.regex(/^[1-9][0-9]*$/u)),
  signup: time,
  first: z.nullable(time),
  paid: z.nullable(time),
});
async function match(db: D1Database, settings: Settings, through: number) {
  const from = settings.GRANT_ATTRIBUTION_FROM;
  const worker = settings.GRANT_ATTRIBUTION;
  if (
    settings.PRODUCT_ANALYTICS !== PRODUCT.enabled ||
    !worker ||
    !from ||
    !/^\d{13}$/u.test(from) ||
    Number(from) >= through
  )
    return null;
  const ids = accounts(settings);
  if (ids.length < minimum) return null;
  const rows = await db
    .prepare(audience)
    .bind(
      through,
      Number(from),
      through - ATTRIBUTION.cohort * LIMITS.day,
      through,
      JSON.stringify(ids),
      capacity + 1,
    )
    .all();
  if (rows.results.length < minimum || rows.results.length > capacity)
    return null;
  const entries = z.array(identity).parse(rows.results);
  if (new Set(entries.map((row) => row.account)).size !== entries.length)
    return null;
  const nonce = crypto.randomUUID();
  const members = await Promise.all(
    entries.map(async ({ account, signup, first, paid }) => ({
      match: await matchFor(nonce, account),
      signup,
      first: first !== null && first < through ? first : null,
      paid,
    })),
  );
  const request: Audience = { nonce, through, members };
  const response = result.safeParse(
    await worker.measure(JSON.stringify(request)),
  );
  if (!response.success) return null;
  const data = response.data;
  if (
    (data.subsidy?.accounts ?? 0) > members.length ||
    (data.exhaustion?.eligible ?? 0) > members.length
  )
    return null;
  return data;
}
export async function welcome(
  db: D1Database,
  settings: Settings,
  through: number,
) {
  if (!settings.GRANT_ATTRIBUTION) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ATTRIBUTION.timeout);
    });
    return await Promise.race([match(db, settings, through), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
