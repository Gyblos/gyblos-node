import { getTableName } from 'drizzle-orm';

import { EVENT, type Fact } from '@gyblos/sdk-analytics';
import type { D1Database } from '@gyblos/worker/d1';

import { COHORT, INGEST } from './constants';
import { accounts, activity, cohorts, credits, facts, pending } from './schema';

const events = getTableName(facts);
const users = getTableName(accounts);
const calls = getTableName(activity);
const orders = getTableName(credits);
const queue = getTableName(pending);
const counts = getTableName(cohorts);
const { day, week, month, retention, partitions, version } = COHORT;
const lifetime = day * retention;
const midnight = (time: number) => Math.floor(time / day) * day;

const signup = `INSERT INTO ${users}(owner,signup,signup_day,covered)
 SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),1 FROM json_each(?) WHERE 1
 ON CONFLICT(owner) DO UPDATE SET signup=NULL WHERE signup<>excluded.signup`;
const queueDays = `INSERT INTO ${queue}(signup_day,due)
 SELECT DISTINCT value,value+${day} FROM json_each(?) WHERE 1 ON CONFLICT(signup_day) DO NOTHING`;
const external = `INSERT INTO ${calls}(owner,day,first,last)
 SELECT json_extract(value,'$[0]'),json_extract(value,'$[2]'),min(json_extract(value,'$[1]')),max(json_extract(value,'$[1]'))
 FROM json_each(?) GROUP BY 1,2
 ON CONFLICT(owner,day) DO UPDATE SET first=min(first,excluded.first),last=max(last,excluded.last)
 WHERE first>excluded.first OR last<excluded.last`;
const confirmed = `INSERT INTO ${orders}(operation,owner,credited)
 SELECT e.operation,e.owner,e.occurred FROM ${events} e JOIN ${users} u ON u.owner=e.owner
 WHERE e.owner IN (SELECT value FROM json_each(?)) AND e.name='${EVENT.CREDIT}' AND u.covered=1
 AND e.occurred>=u.signup AND e.occurred<u.signup+${2 * month * day}
 ON CONFLICT(operation) DO UPDATE SET owner=NULL WHERE owner<>excluded.owner OR credited<>excluded.credited`;
const trim = `DELETE FROM ${orders} WHERE operation IN (
 SELECT operation FROM (SELECT operation,row_number() OVER (PARTITION BY owner ORDER BY credited,operation) position
 FROM ${orders} WHERE owner IN (SELECT value FROM json_each(?))) WHERE position>2)`;
export function project(db: D1Database, items: Fact[]) {
  const sample = ({ owner, time }: Fact) => [owner, time, midnight(time)];
  const signups = items.filter((item) => item.name === EVENT.SIGNUP);
  const successes = items.filter((item) => item.name === EVENT.EXTERNAL);
  const owners = new Set(
    items
      .filter(
        (item) => item.name === EVENT.CREDIT || item.name === EVENT.SIGNUP,
      )
      .map((item) => item.owner),
  );
  const eligible = JSON.stringify([...owners]);
  return [
    ...(signups.length
      ? [
          db.prepare(signup).bind(JSON.stringify(signups.map(sample))),
          db
            .prepare(queueDays)
            .bind(JSON.stringify(signups.map((item) => midnight(item.time)))),
        ]
      : []),
    ...(successes.length
      ? [db.prepare(external).bind(JSON.stringify(successes.map(sample)))]
      : []),
    ...(owners.size
      ? [db.prepare(confirmed).bind(eligible), db.prepare(trim).bind(eligible)]
      : []),
  ];
}
function retained(offset: number) {
  const date = `signup_day+${offset * day}`;
  return `sum(covered=1 AND ${date}<cutoff AND EXISTS(SELECT 1 FROM ${calls} a WHERE a.owner=members.owner AND a.day=${date})),sum(covered=1 AND ${date}<cutoff)`;
}
const eligible = `covered=1 AND signup+${week * day}<=cutoff`;
const payer = `covered=1 AND first_credit IS NOT NULL AND first_credit<signup+${month * day}`;
const mature = `covered=1 AND signup+${month * day}<=cutoff`;
const repeat = `(${payer}) AND first_credit+${month * day}<=cutoff`;
const partition = `SELECT signup_day FROM ${queue} WHERE due<=? ORDER BY due,signup_day LIMIT ${partitions}`;
const rollup = `INSERT OR REPLACE INTO ${counts}
(signup_day,version,through,signups,incomplete,activated,activation_eligible,paid,paid_eligible,repeated,repeat_eligible,retained_d1,eligible_d1,retained_d7,eligible_d7,retained_d30,eligible_d30)
WITH members AS (
 SELECT u.*,min(?,u.signup_day+${lifetime}) cutoff,
 (SELECT min(c.credited) FROM ${orders} c WHERE c.owner=u.owner) first_credit
 FROM ${users} u WHERE u.signup_day IN (${partition})
)
SELECT signup_day,${version},cutoff,count(*),sum(covered=0),
 sum(${eligible} AND EXISTS (SELECT 1 FROM ${calls} a WHERE a.owner=members.owner
 AND a.day BETWEEN signup_day AND signup_day+${week * day} AND a.last>=signup AND a.first<signup+${week * day})),
 sum(${eligible}),sum(${mature} AND ${payer}),sum(${mature}),
 sum(${repeat} AND (SELECT count(*) FROM ${orders} c WHERE c.owner=members.owner AND c.credited<first_credit+${month * day})=2),
 sum(${repeat}),${retained(1)},${retained(week)},${retained(month)}
 FROM members GROUP BY signup_day`;

export function invalidate(db: D1Database, reference: string, now: number) {
  const oldest = midnight(now) - lifetime;
  const open = `owner=? AND (signup_day>=? OR signup_day IN (SELECT signup_day FROM ${queue}))`;
  return [
    db
      .prepare(
        `DELETE FROM ${counts} WHERE signup_day IN (SELECT signup_day FROM ${users} WHERE ${open})`,
      )
      .bind(reference, oldest),
    db
      .prepare(
        `INSERT INTO ${queue}(signup_day,due)
 SELECT signup_day,signup_day+? FROM ${users} WHERE ${open}
 ON CONFLICT(signup_day) DO UPDATE SET due=excluded.due`,
      )
      .bind(day, reference, oldest),
  ];
}

export async function refresh(
  { ANALYTICS_DB: db }: { ANALYTICS_DB: D1Database },
  now: number,
) {
  const cutoff = midnight(now);
  await db.batch([
    db.prepare(rollup).bind(cutoff, cutoff),
    db
      .prepare(`UPDATE ${queue} SET due=? WHERE signup_day IN (${partition})`)
      .bind(cutoff + day, cutoff),
    db
      .prepare(`DELETE FROM ${queue} WHERE signup_day<=? AND due>?`)
      .bind(cutoff - lifetime, cutoff),
  ]);
}
export async function prune(db: D1Database, now: number) {
  const before = midnight(now) - lifetime;
  const remove = (table: string, column: string) =>
    db
      .prepare(
        `DELETE FROM ${table} WHERE rowid IN (
 SELECT rowid FROM ${table} WHERE ${column}<min(?,coalesce((SELECT min(signup_day) FROM ${queue}),?))
 ORDER BY ${column} LIMIT ?)`,
      )
      .bind(before, before, INGEST.prune);
  for (let page = 0; page < INGEST.pages; page++) {
    const deleted = await db.batch([
      remove(users, 'signup_day'),
      remove(calls, 'day'),
      remove(orders, 'credited'),
    ]);
    if (deleted.every((result) => result.meta.changes < INGEST.prune)) return;
  }
}
