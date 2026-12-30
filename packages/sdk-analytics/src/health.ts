import { z } from 'zod/mini';

import { AUDIT } from './constants';
import { reference } from './reference';

const integer = z.int().check(z.nonnegative());
const grouped = z
  .array(
    z.strictObject({
      owner: reference,
      name: z.enum(AUDIT.facts),
      total: z.int().check(z.positive()),
      first: integer,
      last: integer,
      offset: integer,
      low: z.nullable(reference),
      high: z.nullable(reference),
      countA: integer,
      countB: integer,
    }),
  )
  .check(z.maxLength(AUDIT.groups));

export async function deliverySummary(
  input: unknown,
  through: number,
  minimum: number,
) {
  const rows = grouped.safeParse(input);
  if (
    !rows.success ||
    !Number.isSafeInteger(through) ||
    through < AUDIT.day ||
    through % AUDIT.day !== 0 ||
    !Number.isSafeInteger(minimum) ||
    minimum <= 0
  )
    return null;
  const start = through - AUDIT.day;
  let previous = '';
  for (const row of rows.data) {
    const key = row.owner + '/' + row.name;
    if (
      key <= previous ||
      row.first < start ||
      row.last >= through ||
      row.first > row.last ||
      row.offset < (row.first - start) * row.total + row.last - row.first ||
      row.offset > (row.last - start) * row.total - (row.last - row.first) ||
      (row.low === null) !== (row.high === null) ||
      (row.low !== null &&
        row.high !== null &&
        (row.low > row.high || (row.total === 1 && row.low !== row.high)))
    )
      return null;
    previous = key;
  }
  const people = new Set(rows.data.map((row) => row.owner)).size;
  if (people < minimum) return null;
  const counts = { total: 0, countA: 0, countB: 0 };
  const items = rows.data.map((row) => {
    counts.total += row.total;
    counts.countA += row.countA;
    counts.countB += row.countB;
    return [
      row.owner,
      row.name,
      row.total,
      row.first,
      row.last,
      row.offset,
      row.low,
      row.high,
    ];
  });
  if (!Object.values(counts).every(Number.isSafeInteger)) return null;
  const bytes = new TextEncoder().encode(JSON.stringify([through, items]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(AUDIT.radix).padStart(2, '0'),
  ).join('');
  return { ...counts, people, through, fingerprint };
}
