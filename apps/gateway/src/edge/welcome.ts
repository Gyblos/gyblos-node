import { z } from 'zod/mini';

import {
  ATTRIBUTION,
  matchFor,
  type Audience,
  type Participant,
} from '@gyblos/worker/attribution';
import type { D1Database } from '@gyblos/worker/d1';

import { LIMITS, PRODUCT } from '../constants';
import { accounts } from './consent';
import type { Settings } from './friction';
import { postedCredit } from './posted-credit';
import { githubId, scope } from './product-sources';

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

const audience = `SELECT ${githubId} account,u.created_at signup,coalesce(min(p.byok,p.network),p.byok,p.network) first,
 (SELECT min(l.created) FROM credit_ledger l JOIN credit_orders o ON o.owner=l.owner AND o.id=l.ref
 WHERE l.owner=m.owner AND ${postedCredit} AND o.created>=u.created_at AND l.created<?) paid
 FROM product_members m JOIN user u ON u.id=m.owner LEFT JOIN product_paths p ON p.owner=m.owner
 WHERE m.since>=? AND m.since<=u.created_at AND u.created_at>=? AND u.created_at<?
 AND u.email='github-'||u.name||'@accounts.invalid' AND ${scope} AND ${githubId}>?
 GROUP BY account HAVING count(*)=1 ORDER BY account LIMIT ?`;
const identity = z.strictObject({
  account: z.string().check(z.regex(/^[1-9][0-9]*$/u)),
  signup: time,
  first: z.nullable(time),
  paid: z.nullable(time),
});
async function participants(
  db: D1Database,
  ids: string[],
  through: number,
  from: number,
  nonce: string,
  signal: AbortSignal,
) {
  const list = JSON.stringify(ids);
  const found: Participant[] = [];
  let cursor = '';
  for (;;) {
    if (signal.aborted) return null;
    const rows = await db
      .prepare(audience)
      .bind(
        through,
        from,
        through - ATTRIBUTION.cohort * LIMITS.day,
        through,
        list,
        cursor,
        ATTRIBUTION.page,
      )
      .all();
    const records = z.array(identity).parse(rows.results);
    if (found.length + records.length > capacity) return null;
    const last = records.at(-1);
    for (const record of records) {
      if (record.account <= cursor) return null;
      cursor = record.account;
    }
    found.push(
      ...(await Promise.all(
        records.map(async ({ account, signup, first, paid }) => ({
          match: await matchFor(nonce, account),
          signup,
          first: first !== null && first < through ? first : null,
          paid,
        })),
      )),
    );
    if (!last || records.length < ATTRIBUTION.page) return found;
  }
}
async function match(
  db: D1Database,
  settings: Settings,
  through: number,
  signal: AbortSignal,
) {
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
  const nonce = crypto.randomUUID();
  const members = await participants(
    db,
    ids,
    through,
    Number(from),
    nonce,
    signal,
  );
  if (!members || members.length < minimum || signal.aborted) return null;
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
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, ATTRIBUTION.timeout);
    });
    return await Promise.race([
      match(db, settings, through, controller.signal),
      timeout,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
