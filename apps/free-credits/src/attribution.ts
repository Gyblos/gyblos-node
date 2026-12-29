import {
  ATTRIBUTION,
  matchFor,
  type Audience,
  type Participant,
} from '@gyblos/worker/attribution';
import type { D1Database, D1Row } from '@gyblos/worker/d1';

import { CREDIT_LIMITS, CREDIT_RESERVATION_STATES } from './constants';

const participantFields = 4;
const audienceFields = 3;
const { dayMs } = CREDIT_LIMITS;
const { minimum, capacity } = ATTRIBUTION;
const period = ATTRIBUTION.conversion * dayMs;
const horizon = ATTRIBUTION.cohort * dayMs;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && !!value && !Array.isArray(value);
}
function instant(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function member(item: unknown, through: number): item is Participant {
  if (!object(item) || Object.keys(item).length !== participantFields)
    return false;
  const { match, signup, first, paid } = item;
  if (!instant(signup) || signup < through - horizon || signup >= through)
    return false;
  return (
    typeof match === 'string' &&
    /^[A-Za-z0-9+/]{43}=$/u.test(match) &&
    [first, paid].every(
      (value) =>
        value === null ||
        (instant(value) && value >= signup && value < through),
    )
  );
}
function read(input: unknown, through: number): Audience | null {
  if (
    typeof input !== 'string' ||
    input.length > ATTRIBUTION.bytes ||
    input.trim() !== input ||
    new TextEncoder().encode(input).length > ATTRIBUTION.bytes
  )
    return null;
  let body: unknown;
  try {
    body = JSON.parse(input);
  } catch {
    return null;
  }
  if (
    !object(body) ||
    Object.keys(body).length !== audienceFields ||
    body.through !== through
  )
    return null;
  const { nonce, members } = body;
  if (
    typeof nonce !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      nonce,
    )
  )
    return null;
  if (
    !Array.isArray(members) ||
    members.length < minimum ||
    members.length > capacity
  )
    return null;
  const list: Participant[] = [];
  const seen = new Set<string>();
  for (const item of members) {
    if (!member(item, through) || seen.has(item.match)) return null;
    seen.add(item.match);
    list.push(item);
  }
  return { members: list, through, nonce };
}

const { REPORTED, RESERVED } = CREDIT_RESERVATION_STATES;
const claims = `SELECT c.github_user_id account,c.created_at claimed,g.created_at issued,g.budget_usd_micros budget,g.remaining_usd_micros remaining,
 (SELECT count(*) FROM credit_claims t WHERE t.grant_id=g.id) owners,
 coalesce(sum(r.actual_usd_micros) FILTER(WHERE r.state='${REPORTED}'),0) live,
 coalesce(sum(r.actual_usd_micros) FILTER(WHERE r.state='${REPORTED}' AND r.updated_at<?),0) reported,
 coalesce(sum(r.reserved_usd_micros) FILTER(WHERE r.state='${RESERVED}'),0) reserved,
 max(r.updated_at) FILTER(WHERE r.state='${REPORTED}' AND r.actual_usd_micros>0 AND r.updated_at<?) final,
 coalesce(min(r.created_at>=g.created_at AND r.updated_at>=r.created_at AND typeof(r.reserved_usd_micros)='integer' AND r.reserved_usd_micros>=0 AND
 ((r.state='${RESERVED}' AND r.actual_usd_micros IS NULL) OR
 (r.state='${REPORTED}' AND typeof(r.actual_usd_micros)='integer' AND r.actual_usd_micros BETWEEN 0 AND r.reserved_usd_micros))) FILTER(WHERE r.id IS NOT NULL),1) valid
 FROM credit_claims c JOIN credit_grants g ON g.id=c.grant_id LEFT JOIN credit_reservations r ON r.grant_id=g.id
 WHERE c.created_at>=? AND c.created_at<? AND c.github_user_id>? GROUP BY c.github_user_id ORDER BY c.github_user_id LIMIT ?`;
function verified(row: D1Row, entry: Participant, through: number) {
  const { claimed, budget, remaining, live, reported, reserved, final } = row;
  if (
    !instant(claimed) ||
    claimed < entry.signup ||
    claimed !== row.issued ||
    row.owners !== 1
  )
    return;
  if (
    row.valid !== 1 ||
    !instant(budget) ||
    !budget ||
    !instant(remaining) ||
    !instant(live) ||
    !instant(reported) ||
    reported > live ||
    !instant(reserved) ||
    budget !== remaining + live + reserved
  )
    throw Error();
  if (
    final !== null &&
    (!instant(final) || final < claimed || final >= through)
  )
    return;
  return {
    entry,
    reported,
    spent: reported === budget && instant(final) ? final : null,
  };
}
type Linked = NonNullable<ReturnType<typeof verified>>;
function convert(group: Linked[], through: number) {
  const delays: number[] = [];
  let prior = 0;
  let eligible = 0;
  for (const { entry, spent } of group) {
    if (spent === null || spent + period > through) continue;
    eligible++;
    const paid = entry.paid;
    if (paid === null) continue;
    if (paid < spent) prior++;
    else if (paid < spent + period) delays.push(paid - spent);
  }
  if (eligible < minimum) return null;
  delays.sort((left, right) => left - right);
  const at = (percent: number) =>
    delays.length >= minimum
      ? (delays[Math.ceil(delays.length * percent) - 1] ?? null)
      : null;
  const median = 0.5;
  const tail = 0.95;
  return {
    eligible,
    prior,
    converted: delays.length,
    p50: at(median),
    p95: at(tail),
  };
}
function summarize(group: Linked[], through: number) {
  const cohort = group.filter(
    ({ entry }) => entry.signup + ATTRIBUTION.activation * dayMs <= through,
  );
  const activated = cohort.filter(
    ({ entry }) =>
      entry.first !== null &&
      entry.first < entry.signup + ATTRIBUTION.activation * dayMs,
  ).length;
  const reported = cohort.reduce((total, row) => total + row.reported, 0);
  if (!Number.isSafeInteger(reported)) return null;
  const subsidy =
    activated >= minimum
      ? { accounts: cohort.length, activated, reported }
      : null;
  const exhaustion = convert(group, through);
  return subsidy || exhaustion ? { subsidy, exhaustion } : null;
}
export async function grantConversion(
  db: D1Database,
  body: unknown,
  now: number,
) {
  const through = now - (now % dayMs);
  const audience = read(body, through);
  if (!audience) return null;
  try {
    const { nonce, members } = audience;
    const roster = new Map(members.map((person) => [person.match, person]));
    const deadline = Date.now() + ATTRIBUTION.timeout;
    const group: Linked[] = [];
    let after = 0;
    while (roster.size) {
      if (Date.now() >= deadline) return null;
      const rows = await db
        .prepare(claims)
        .bind(
          through,
          through,
          through - horizon,
          through,
          after,
          ATTRIBUTION.page,
        )
        .all();
      const entries = await Promise.all(
        rows.results.map(async (row) => {
          if (!instant(row.account) || row.account <= after) throw Error();
          return { match: await matchFor(nonce, String(row.account)), row };
        }),
      );
      for (const { match, row } of entries) {
        if (!instant(row.account) || row.account <= after) return null;
        after = row.account;
        const entry = roster.get(match);
        if (!entry) continue;
        roster.delete(match);
        const linked = verified(row, entry, through);
        if (linked) group.push(linked);
      }
      if (entries.length < ATTRIBUTION.page) break;
    }
    return summarize(group, through);
  } catch {
    return null;
  }
}
