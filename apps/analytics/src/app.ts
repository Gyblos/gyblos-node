import { getTableName } from 'drizzle-orm';

import { EVENT, parseBatch, parseFact } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';
import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

import { INGEST } from './constants';
import { project, prune, refresh } from './projections';
import { facts, intents } from './schema';

export { readDashboard } from './dashboard';
export { refresh };

export interface Bindings {
  ANALYTICS_DB: D1Database;
  ANALYTICS_LIMITER: RateLimiter;
  REPORTS_ENABLED?: string;
  ANALYTICS_ENABLED?: string;
  ANALYTICS_ORIGIN?: string;
}
export function closed() {
  return new Response(null, { status: INGEST.blocked });
}
const clicks = getTableName(intents);
const operations = getTableName(facts);
const insertIntent = `INSERT INTO ${clicks} (id,name,version,occurred,received,dimension)
 VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=NULL
 WHERE name<>excluded.name OR version<>excluded.version OR occurred<>excluded.occurred OR dimension<>excluded.dimension`;
const insertFact = `INSERT INTO ${operations} (name,operation,owner,version,occurred,received)
 VALUES (?,?,?,?,?,?) ON CONFLICT(name,operation) DO UPDATE SET owner=NULL
 WHERE owner<>excluded.owner OR version<>excluded.version OR occurred<>excluded.occurred`;

function validOrigin(configured: string | undefined, source: unknown) {
  if (!configured || source !== configured) return false;
  const url = new URL(configured);
  return url.protocol === 'https:' && url.origin === configured;
}
export async function receiveBrowser(
  bindings: Bindings,
  body: unknown,
  origin: unknown,
  consent: unknown,
  now: number,
) {
  try {
    if (
      bindings.ANALYTICS_ENABLED !== INGEST.enabled ||
      consent !== true ||
      typeof body !== 'string' ||
      !validOrigin(bindings.ANALYTICS_ORIGIN, origin)
    )
      return false;
    if (!(await allowed(bindings.ANALYTICS_LIMITER, INGEST.browser)))
      return false;
    const items = parseBatch(body, now);
    if (!items || items.some((item) => item.id !== item.id.toLowerCase()))
      return false;
    const statements = items.map((item) => {
      const value =
        item.name === EVENT.LOGIN
          ? item.properties.provider
          : item.name === EVENT.COPY
            ? item.properties.language
            : item.properties.surface;
      return bindings.ANALYTICS_DB.prepare(insertIntent).bind(
        item.id,
        item.name,
        item.version,
        item.time,
        now,
        value,
      );
    });
    await bindings.ANALYTICS_DB.batch(statements);
    return true;
  } catch {
    return false;
  }
}
export async function receiveFact(
  bindings: Bindings,
  body: unknown,
  now: number,
) {
  try {
    if (
      bindings.ANALYTICS_ENABLED !== INGEST.enabled ||
      typeof body !== 'string' ||
      body.length > INGEST.factBytes ||
      new TextEncoder().encode(body).length > INGEST.factBytes ||
      !Number.isSafeInteger(now) ||
      now < 0
    )
      return false;
    if (!(await allowed(bindings.ANALYTICS_LIMITER, INGEST.server)))
      return false;
    const item = parseFact(JSON.parse(body));
    if (
      !item ||
      item.time <= now - INGEST.retention ||
      item.time > now + INGEST.future ||
      item.owner !== item.owner.toLowerCase() ||
      item.operation !== item.operation.toLowerCase()
    )
      return false;
    const statement = bindings.ANALYTICS_DB.prepare(insertFact).bind(
      item.name,
      item.operation,
      item.owner,
      item.version,
      item.time,
      now,
    );
    await bindings.ANALYTICS_DB.batch([
      statement,
      ...project(bindings.ANALYTICS_DB, item),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function expire(bindings: Bindings, now: number) {
  const db = bindings.ANALYTICS_DB;
  const results = await Promise.allSettled([
    expireRaw(db, now),
    db
      .prepare('DELETE FROM analytics_reads WHERE accessed<=?')
      .bind(now - INGEST.retention)
      .run(),
    prune(db, now),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}
async function expireRaw(db: D1Database, now: number) {
  for (let page = 0; page < INGEST.pages; page++) {
    const results = await db.batch(
      [clicks, operations].map((table) =>
        db
          .prepare(
            `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE received<=? ORDER BY received LIMIT ?)`,
          )
          .bind(now - INGEST.retention, INGEST.prune),
      ),
    );
    if (results.every((result) => result.meta.changes < INGEST.prune)) return;
  }
}
