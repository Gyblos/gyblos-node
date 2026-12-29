import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import type { D1Database, D1PreparedStatement } from './d1';

export const preparedReports = sqliteTable('prepared_reports', {
  days: integer('days').primaryKey(),
  lease: text('lease').notNull(),
  claimed: integer('claimed').notNull(),
  checked: integer('checked'),
  policy: text('policy'),
  payload: text('payload'),
});
const limits = {
  minimum: 50_000,
  interval: 600_000,
  expires: 900_000,
  bytes: 262144,
} as const;
export function discardReports(db: D1Database) {
  return db.prepare('DELETE FROM prepared_reports');
}
export interface Preparation {
  db: D1Database;
  now: number;
  through: number;
  week: number;
  day: number;
  policy: unknown;
  volume: D1PreparedStatement;
}
async function large({ volume, through, week, day }: Preparation) {
  const rows = await volume
    .bind(through - 2 * week * day, through, limits.minimum - 1)
    .all();
  return rows.results.length > 0;
}
async function key(policy: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(policy));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}
function claim(
  { db, now, through }: Preparation,
  days: number,
  lease: string,
  policy: string,
) {
  return db
    .prepare(
      `INSERT INTO prepared_reports(days,lease,claimed) VALUES(?,?,?)
 ON CONFLICT(days) DO UPDATE SET lease=excluded.lease,claimed=excluded.claimed
 WHERE claimed<=? OR claimed<? OR claimed>? OR (checked=claimed AND policy<>?)`,
    )
    .bind(days, lease, now, now - limits.interval, through, now, policy);
}
export async function prepareReports<T>(
  input: Preparation,
  shared: () => Promise<T>,
  load: (days: number, common: T) => Promise<unknown>,
) {
  const { db, now, through, week } = input;
  if (!(await large(input))) {
    await discardReports(db).run();
    return;
  }
  const policy = await key(input.policy);
  const lease = crypto.randomUUID();
  const periods = [week, 2 * week];
  const claims = await db.batch(
    periods.map((days) => claim(input, days, lease, policy)),
  );
  const claimed = periods.filter((_, i) => claims[i]?.meta.changes === 1);
  if (!claimed.length) return;
  try {
    const common = await shared();
    const writes: D1PreparedStatement[] = [];
    for (const days of claimed) {
      const result = await load(days, common);
      if (!result) throw Error();
      const data = JSON.stringify(result);
      if (new TextEncoder().encode(data).byteLength > limits.bytes)
        throw Error();
      writes.push(
        db
          .prepare(
            'UPDATE prepared_reports SET checked=?,policy=?,payload=? WHERE days=? AND lease=?',
          )
          .bind(now, policy, data, days, lease),
      );
    }
    await db.batch(writes);
  } catch {
    await db.batch([
      db
        .prepare(
          'DELETE FROM prepared_reports WHERE lease=? AND (checked IS NULL OR checked<? OR policy<>?)',
        )
        .bind(lease, Math.max(through, now - limits.expires), policy),
      db
        .prepare(
          'UPDATE prepared_reports SET claimed=checked WHERE lease=? AND checked IS NOT NULL',
        )
        .bind(lease),
    ]);
    throw Error('Preparation failed');
  }
}
export async function preparedReport(
  input: Preparation,
  days: number,
  live: () => Promise<unknown>,
  audit?: D1PreparedStatement,
): Promise<unknown> {
  const { db, now, through, week } = input;
  if (days !== week && days !== week * 2) return null;
  if (!(await large(input))) return live();
  const read = db
    .prepare(
      'SELECT payload FROM prepared_reports WHERE days=? AND policy=? AND checked>=? AND checked<=?',
    )
    .bind(
      days,
      await key(input.policy),
      Math.max(through, now - limits.expires),
      now,
    );
  const results = await db.batch(audit ? [audit, read] : [read]);
  if (audit && results[0]?.meta.changes !== 1)
    throw Error('Report audit failed');
  const saved = results.at(-1)?.results?.[0]?.payload;
  if (typeof saved !== 'string' || saved.length > limits.bytes) return null;
  return JSON.parse(saved);
}
