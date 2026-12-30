import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import type { D1Database, D1Row } from './d1';

export const reportSnapshot = sqliteTable('operator_snapshot', {
  id: integer('id').primaryKey(),
  checked: integer('checked').notNull(),
  totals: text('totals').notNull(),
});
const freshness = 300_000;
function decode(raw: unknown, fields: readonly string[]): D1Row | null {
  if (typeof raw !== 'string') throw Error('Missing snapshot');
  const values: unknown = JSON.parse(raw);
  if (values === null) return null;
  if (!Array.isArray(values) || values.length !== fields.length)
    throw Error('Invalid snapshot');
  const data: D1Row = {};
  for (const [i, key] of fields.entries()) {
    const value: unknown = values[i];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      throw Error('Invalid report amount');
    data[key] = value;
  }
  return data;
}
export async function snapshot(
  db: D1Database,
  now: number,
  fields: readonly string[],
  load: () => Promise<D1Row | null>,
) {
  const saved = (
    await db
      .prepare(
        'SELECT checked,totals FROM operator_snapshot WHERE id=1 AND checked>? AND checked<=?',
      )
      .bind(now - freshness, now)
      .all()
  ).results[0];
  if (saved && typeof saved.checked === 'number')
    return { asOf: saved.checked, data: decode(saved.totals, fields) };
  const current = await load();
  const totals = JSON.stringify(current && fields.map((key) => current[key]));
  const data = decode(totals, fields);
  await db
    .prepare(
      'INSERT INTO operator_snapshot(id,checked,totals) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET checked=excluded.checked,totals=excluded.totals WHERE checked<=excluded.checked',
    )
    .bind(now, totals)
    .run();
  return { asOf: now, data };
}
