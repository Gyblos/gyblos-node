import { LANDING, parseLanding } from '@gyblos/sdk-analytics';
import { allowed } from '@gyblos/worker/rate-limit';

import type { Bindings } from './app';
import { INGEST } from './constants';

export function validOrigin(configured: string | undefined, source: unknown) {
  if (!configured || source !== configured) return false;
  const url = new URL(configured);
  return url.protocol === 'https:' && url.origin === configured;
}
async function digest(value: string) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
async function erase(
  { ANALYTICS_DB: db }: Bindings,
  view: string,
  now: number,
) {
  await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO analytics_forgotten(reference,removed) VALUES('landing/'||?,?)",
      )
      .bind(view, now),
    db.prepare('DELETE FROM analytics_landings WHERE id=?').bind(view),
  ]);
  return true;
}
export async function recordLanding(
  bindings: Bindings,
  body: unknown,
  origin: unknown,
  consent: unknown,
  now: number,
) {
  try {
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !validOrigin(bindings.LANDING_ORIGIN, origin)
    )
      return false;
    const event = parseLanding(body);
    if (!event || !(await allowed(bindings.ANALYTICS_LIMITER, INGEST.landing)))
      return false;
    if (event.kind === LANDING.withdraw)
      return erase(bindings, event.view, now).catch(() => false);
    if (
      consent !== true ||
      bindings.LANDING_ENABLED !== INGEST.enabled ||
      bindings.ANALYTICS_ENABLED !== INGEST.enabled
    )
      return false;
    const db = bindings.ANALYTICS_DB;
    if (event.kind === LANDING.click) {
      const result = await db
        .prepare(
          'UPDATE analytics_landings SET clicked=? WHERE id=? AND clicked IS NULL AND received>? AND received<=?',
        )
        .bind(now, event.view, now - INGEST.retention, now)
        .run();
      return result.meta.changes === 1;
    }
    const ticket = crypto.randomUUID();
    const saved = await db
      .prepare(
        `INSERT OR IGNORE INTO analytics_landings(id,received,source,referrer,campaign,language,ticket)
 SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM analytics_forgotten WHERE reference='landing/'||?)`,
      )
      .bind(
        event.view,
        now,
        event.source,
        event.referrer,
        event.campaign,
        event.language,
        await digest(ticket),
        event.view,
      )
      .run();
    return saved.meta.changes === 1 ? ticket : false;
  } catch {
    return false;
  }
}
export async function arrival(
  bindings: Bindings,
  ticket: string,
  visit: string,
  now: number,
) {
  return bindings.ANALYTICS_DB.prepare(
    `UPDATE analytics_landings SET ticket=NULL,visit=?,arrived=? WHERE ticket=? AND visit IS NULL
 AND received>? AND received<=? AND NOT EXISTS(SELECT 1 FROM analytics_forgotten WHERE reference=?)`,
  ).bind(visit, now, await digest(ticket), now - LANDING.ttl, now, visit);
}
