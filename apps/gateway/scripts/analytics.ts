import * as z from 'zod/mini';

import { EVENT, parseBatch, parseFact } from '@gyblos/sdk-analytics';

import { CREDIT_EVENT, LIMITS, RESULT } from '../src/constants';

const bytes = 4_194_304;
const week = 7;
const month = 30;
const percentile = {
  median: 50,
  high: 90,
  tail: 95,
  extreme: 99,
  scale: 100,
} as const;
const count = z.int().check(z.nonnegative());
const uuid = z.uuidv4();
const call = z.strictObject({
  id: uuid,
  owner: uuid,
  started: count,
  external: z.boolean(),
  status: z.enum(RESULT),
  stream: z.boolean(),
  first: z.nullable(count),
  total: z.nullable(count),
});
const entry = z.strictObject({
  seq: z.int().check(z.positive()),
  owner: uuid,
  ref: uuid,
  kind: z.enum(CREDIT_EVENT),
  time: count,
  amount: count,
  available: count,
  held: count,
});
const input = z.strictObject({
  from: count,
  until: count,
  batches: z.array(z.strictObject({ body: z.string(), received: count })),
  facts: z.array(z.unknown()),
  calls: z.array(call),
  ledger: z.array(entry),
});
type Entry = z.infer<typeof entry>;
function unique<T>(rows: T[], key: (row: T) => string | number) {
  const seen = new Map<string | number, T>();
  for (const row of rows) {
    const id = key(row);
    const previous = seen.get(id);
    if (
      previous !== undefined &&
      JSON.stringify(previous) !== JSON.stringify(row)
    )
      throw Error();
    seen.set(id, row);
  }
  return [...seen.values()];
}
function balances(rows: Entry[], from: number) {
  const latest = new Map<string, Entry>();
  const open = new Map<string, Entry>();
  const holds = new Set<string>();
  const orders = new Set<string>();
  const payers = new Map<string, number>();
  let orderCount = 0;
  let credited = 0;
  let captured = 0;
  for (const row of unique(rows, (row) => row.seq).sort(
    (left, right) => left.seq - right.seq,
  )) {
    const prior = latest.get(row.owner);
    let available = prior?.available ?? 0;
    let held = prior?.held ?? 0;
    const { ref, kind, amount, owner, time } = row;
    if (kind === CREDIT_EVENT.TOPUP) {
      if (orders.has(ref) || amount === 0) throw Error();
      orders.add(ref);
      available += amount;
      if (time >= from) {
        orderCount++;
        credited += amount;
        payers.set(owner, Math.min(time, payers.get(owner) ?? time));
      }
    } else if (kind === CREDIT_EVENT.HOLD) {
      if (holds.has(ref)) throw Error();
      holds.add(ref);
      open.set(ref, row);
      available -= amount;
      held += amount;
    } else {
      const hold = open.get(ref);
      if (!hold || hold.owner !== owner || amount > hold.amount) throw Error();
      if (kind === CREDIT_EVENT.RELEASE && amount !== hold.amount)
        throw Error();
      open.delete(ref);
      const cost = kind === CREDIT_EVENT.CAPTURE ? amount : 0;
      if (time >= from) captured += cost;
      held -= hold.amount;
      available += hold.amount - cost;
    }
    if (available !== row.available || held !== row.held) throw Error();
    latest.set(owner, row);
  }
  let available = 0;
  let held = 0;
  for (const row of latest.values()) {
    available += row.available;
    held += row.held;
  }
  if (![available, held, credited, captured].every(Number.isSafeInteger))
    throw Error();
  return {
    payers,
    usdMicros: {
      credited,
      captured,
      available,
      held,
      orders: orderCount,
      payers: payers.size,
    },
  };
}
function timing(values: (number | null)[]) {
  const samples = values
    .filter((value) => value !== null)
    .sort((left, right) => left - right);
  const rank = (percent: number) =>
    samples[Math.ceil((samples.length * percent) / percentile.scale) - 1] ??
    null;
  return {
    eligible: values.length,
    samples: samples.length,
    p50: rank(percentile.median),
    p90: rank(percentile.high),
    p95: rank(percentile.tail),
    p99: rank(percentile.extreme),
  };
}
function calculate(raw: unknown) {
  const { from, until, batches, facts, calls, ledger } = input.parse(raw);
  if (from >= until || ledger.some((row) => row.time >= until)) throw Error();
  const inside = (time: number) => time >= from && time < until;
  const { intents, trusted } = events(batches, facts, inside);
  validateTimings(calls);
  const attempts = unique(calls, (row) => row.id);
  const ok = attempts.flatMap((row) => {
    if (row.status !== RESULT.OK || row.total === null) return [];
    const completed = row.started + row.total;
    return inside(completed) ? [{ ...row, completed }] : [];
  });
  const streams = ok.filter((row) => row.stream);
  const { payers, usdMicros } = balances(ledger, from);
  const signups = new Map<string, number>();
  for (const item of trusted) {
    if (item.name !== EVENT.SIGNUP) continue;
    if (signups.has(item.owner)) throw Error();
    signups.set(item.owner, item.time);
  }
  const active = new Map<string, number>();
  const days = new Set<string>();
  const day = (time: number) => Math.floor(time / LIMITS.day);
  for (const row of ok) {
    if (!row.external) continue;
    const start = signups.get(row.owner);
    if (start === undefined || row.started < start) continue;
    active.set(
      row.owner,
      Math.min(row.completed, active.get(row.owner) ?? row.completed),
    );
    days.add(row.owner + '/' + day(row.completed));
  }
  function cohort(length: number, when: Map<string, number>, exact = false) {
    let converted = 0;
    let eligible = 0;
    for (const [owner, start] of signups) {
      const end = exact
        ? (day(start) + length + 1) * LIMITS.day
        : start + length * LIMITS.day;
      if (end > until) continue;
      eligible++;
      const time = when.get(owner);
      if (
        exact
          ? days.has(owner + '/' + (day(start) + length))
          : time !== undefined && time >= start && time < end
      )
        converted++;
    }
    return {
      converted,
      eligible,
      rate: eligible ? converted / eligible : null,
    };
  }
  return {
    from,
    until,
    clicks: intents.filter((item) => item.name === EVENT.LOGIN).length,
    sessions: trusted.filter((item) => item.name === EVENT.SESSION).length,
    keysCreated: trusted.filter((item) => item.name === EVENT.KEY).length,
    keysRevoked: trusted.filter((item) => item.name === EVENT.REVOKED).length,
    signups: signups.size,
    externalOwners: new Set(
      ok.filter((row) => row.external).map((row) => row.owner),
    ).size,
    interrupted: attempts.filter(
      (row) => row.status === RESULT.INTERRUPTED && inside(row.started),
    ).length,
    legacyFirstDelta: timing(streams.map((row) => row.first)),
    legacyTotal: timing(ok.map((row) => row.total)),
    activation7d: cohort(week, active),
    paid30d: cohort(month, payers),
    retentionD1: cohort(1, active, true),
    retentionD7: cohort(week, active, true),
    retentionD30: cohort(month, active, true),
    usdMicros,
  };
}
export function report(raw: unknown) {
  try {
    return calculate(raw);
  } catch {
    return null;
  }
}
async function main() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk)) throw Error();
    size += chunk.length;
    if (size > bytes) throw Error();
    chunks.push(chunk);
  }
  const result = report(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (!result) throw Error();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (import.meta.main)
  void main().catch(() => {
    process.stderr.write('Invalid or inconsistent analytics snapshot.\n');
    process.exitCode = 1;
  });

type Snapshot = z.infer<typeof input>;
function events(
  batches: Snapshot['batches'],
  facts: Snapshot['facts'],
  inside: (time: number) => boolean,
) {
  const intents = unique(
    batches.flatMap(({ body, received }) => {
      const items = parseBatch(body, received);
      if (!items) throw Error();
      return items;
    }),
    (item) => item.id,
  ).filter((item) => inside(item.time));
  const trusted = unique(
    facts.map((value) => {
      const parsed = parseFact(value);
      if (!parsed) throw Error();
      return parsed;
    }),
    (item) => item.name + '/' + item.operation,
  ).filter((item) => inside(item.time));
  return { intents, trusted };
}

function validateTimings(calls: Snapshot['calls']) {
  if (
    calls.some(
      (row) =>
        row.first !== null &&
        (!row.stream || (row.total !== null && row.first > row.total)),
    )
  )
    throw Error();
}
