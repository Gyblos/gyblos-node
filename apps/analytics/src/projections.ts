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

function trim(db: D1Database, owner: string) {
  return db
    .prepare(
      `DELETE FROM ${orders} WHERE owner=?
 AND operation NOT IN (SELECT c.operation FROM ${orders} c JOIN ${users} u ON u.owner=c.owner
 WHERE c.owner=? AND c.credited>=u.signup AND c.credited<u.signup+${2 * month * day}
 ORDER BY c.credited,c.operation LIMIT 2)`,
    )
    .bind(owner, owner);
}
export function project(db: D1Database, item: Fact) {
  const { owner, time, operation } = item;
  const date = midnight(time);
  switch (item.name) {
    case EVENT.SIGNUP:
      return [
        db
          .prepare(
            `INSERT INTO ${users}(owner,signup,signup_day,covered) VALUES (?,?,?,1)
 ON CONFLICT(owner) DO UPDATE SET signup=NULL WHERE signup<>excluded.signup`,
          )
          .bind(owner, time, date),
        db
          .prepare(
            `INSERT INTO ${queue}(signup_day,due) VALUES (?,?) ON CONFLICT(signup_day) DO NOTHING`,
          )
          .bind(date, date + day),
        db
          .prepare(
            `INSERT INTO ${orders}(operation,owner,credited)
 SELECT operation,owner,occurred FROM ${events}
 WHERE owner=? AND name='${EVENT.CREDIT}' AND occurred>=? AND occurred<?
 ORDER BY occurred,operation LIMIT 2 ON CONFLICT(operation) DO NOTHING`,
          )
          .bind(owner, time, time + 2 * month * day),
        trim(db, owner),
      ];
    case EVENT.EXTERNAL:
      return [
        db
          .prepare(
            `INSERT INTO ${calls}(owner,day,first,last) VALUES (?,?,?,?)
 ON CONFLICT(owner,day) DO UPDATE SET first=min(first,excluded.first),last=max(last,excluded.last)
 WHERE first>excluded.first OR last<excluded.last`,
          )
          .bind(owner, date, time, time),
      ];
    case EVENT.CREDIT:
      return [
        db
          .prepare(
            `INSERT INTO ${orders}(operation,owner,credited)
 SELECT ?,owner,? FROM ${users} WHERE owner=? AND covered=1 AND signup<=? AND signup+ ${2 * month * day}>?
 ON CONFLICT(operation) DO UPDATE SET owner=NULL WHERE owner<>excluded.owner OR credited<>excluded.credited`,
          )
          .bind(operation, time, owner, time, time),
        trim(db, owner),
      ];
    default:
      return [];
  }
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
