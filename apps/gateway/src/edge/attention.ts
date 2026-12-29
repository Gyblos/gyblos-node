import type { D1Database, D1Result, D1Row } from '@gyblos/worker/d1';

import {
  ACTIVITY,
  CREDIT_EVENT,
  LIMITS,
  LOGIN_EXIT,
  METHODS,
  PRODUCT,
  REPORT_MINIMUM,
  REVIEW_REASON,
} from '../constants';
import { accounts } from './consent';
import { members, type Settings } from './friction';
import { postedCredit } from './posted-credit';

const minimum = REPORT_MINIMUM;
const reasons = Object.values(LOGIN_EXIT)
  .map(
    (reason) =>
      `count(*) FILTER(WHERE l.completed IS NULL AND e.reason='${reason}') ${reason}`,
  )
  .join(',');
export const oauth = `SELECT count(*) attempts,count(l.completed) completed,count(DISTINCT v.person) FILTER (WHERE l.completed IS NOT NULL) accounts,
 count(*) FILTER(WHERE l.registered=1 AND l.completed IS NOT NULL) registered,${reasons},
 count(*) FILTER(WHERE l.completed IS NULL AND e.id IS NULL AND l.started<=?) abandoned,
 count(*) FILTER(WHERE l.completed IS NULL AND e.id IS NULL AND l.started>?) pending
 FROM product_logins l JOIN product_visits v ON v.visit=l.visit LEFT JOIN product_exits e ON e.id=l.id
 WHERE l.started>=? AND l.started<? HAVING count(DISTINCT v.person) FILTER (WHERE l.completed IS NOT NULL)>=${minimum}`;
export function sessionSummary(row?: D1Row) {
  if (!row) return null;
  const { attempts, completed, accounts, registered, ...exits } = row;
  return { attempts, completed, accounts, registered, exits };
}
const open = `SELECT count(DISTINCT m.owner) accounts, count(*) calls,sum(h.amount) amount,?-min(m.created) oldest
 FROM managed_calls m LEFT JOIN credit_ledger h ON h.operation='${CREDIT_EVENT.HOLD}/'||m.id
 LEFT JOIN credit_ledger e ON e.operation='end/'||m.id
 WHERE m.resolved IS NULL AND m.created<=? AND m.review<=?
 HAVING accounts>=${minimum} AND min(coalesce(h.owner=m.owner AND h.kind='${CREDIT_EVENT.HOLD}'
 AND h.ref=m.id AND h.amount=m.ceiling AND h.amount>=0 AND h.created=m.created AND e.seq IS NULL,0))=1`;
const matched = `credit_reviews r JOIN credit_ledger l ON l.proof=r.proof AND r.owner=l.owner
 JOIN credit_orders o ON o.id=l.ref`;
const reviewed = `o.method='${METHODS.CARD}' AND r.proof LIKE '${METHODS.CARD}/pi\\_%' ESCAPE '\\' AND ${postedCredit}`;
const reviews = `SELECT count(DISTINCT o.owner) accounts,count(*) orders,sum(l.amount) associated,?-min(r.created) oldest
 FROM ${matched} WHERE r.created<=? AND l.created<=? AND ${reviewed} HAVING accounts>=${minimum}`;
const flagged = `SELECT * FROM (WITH ${members} SELECT p.reason,count(DISTINCT o.owner) accounts,count(*) orders FROM product_reviews p
 JOIN members m ON m.owner=p.owner JOIN credit_orders o ON o.id=p.id AND o.owner=p.owner
 JOIN credit_ledger l ON l.operation='${CREDIT_EVENT.TOPUP}/'||o.id JOIN credit_reviews r ON r.proof=l.proof AND r.owner=l.owner
 WHERE p.created>=? AND p.created<? AND p.reason IN (?,?) AND ${reviewed}
 AND r.created>=m.since AND l.created>=m.since AND r.created<=p.created AND l.created<=p.created
 GROUP BY p.reason HAVING accounts>=${minimum} ORDER BY p.reason)`;
const activity = `SELECT * FROM (WITH ${members} SELECT a.kind,count(DISTINCT a.owner) accounts,sum(a.total) total FROM product_activities a
 JOIN members m ON m.owner=a.owner WHERE a.day>=? AND a.day<? AND a.day+${LIMITS.day}>m.since
 AND a.total>0 AND a.kind IN (SELECT value FROM json_each(?))
 GROUP BY a.kind HAVING accounts>=${minimum} ORDER BY a.kind)`;
function rows(result?: D1Result) {
  if (!result?.results) throw Error('Missing aggregate');
  return result.results;
}
export async function attention(
  db: D1Database,
  settings: Settings,
  since: number,
  through: number,
  now: number,
) {
  const permitted = accounts(settings);
  const enabled =
    settings.PRODUCT_ANALYTICS === PRODUCT.enabled &&
    permitted.length >= minimum;
  const list = JSON.stringify(permitted);
  const [all, due, card, notes, outcomes] = await db.batch([
    db.prepare(open).bind(now, now, Number.MAX_SAFE_INTEGER),
    db.prepare(open).bind(now, now, now),
    db.prepare(reviews).bind(now, now, now),
    ...(enabled
      ? [
          db
            .prepare(flagged)
            .bind(
              list,
              since,
              through,
              REVIEW_REASON.dispute,
              REVIEW_REASON.refund,
            ),
          db
            .prepare(activity)
            .bind(
              list,
              since,
              through,
              JSON.stringify(Object.values(ACTIVITY)),
            ),
        ]
      : []),
  ]);
  const holds = rows(all)[0] ?? null;
  return {
    activities: enabled ? rows(outcomes) : null,
    attention: {
      holds,
      due: holds ? (rows(due)[0] ?? null) : null,
      reviews: rows(card)[0] ?? null,
      reasons: enabled ? rows(notes) : [],
    },
  };
}
