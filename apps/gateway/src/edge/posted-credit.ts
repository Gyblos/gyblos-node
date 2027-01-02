import { CREDIT_EVENT, CREDITS } from '../constants';
import { topupPrefix } from './ledger';

export const posting = `l.operation='${topupPrefix}'||o.id`;
export const postedCredit = `${posting} AND l.kind='${CREDIT_EVENT.TOPUP}' AND l.ref=o.id AND l.owner=o.owner
 AND typeof(o.cents)='integer' AND o.cents>0 AND l.amount=o.cents*${CREDITS.microsPerCent}
 AND length(trim(l.proof))>0 AND l.created>=o.created`;

function atomic(field: string) {
  return `(m.${field} IS NOT NULL AND CAST(m.${field} AS INTEGER) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
 AND CAST(CAST(m.${field} AS INTEGER) AS TEXT)=m.${field})`;
}
export const validAmount = `typeof(l.amount)='integer' AND l.amount BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}`;
const measured = `${validAmount} AND ${atomic('approved')}`;
export const paidCapture = `(${measured} AND l.amount>0 AND CAST(m.approved AS INTEGER)>0)`;
export const validCapture = `${measured} AND (l.amount=0)=(m.approved='0')
 AND typeof(h.amount)='integer' AND h.amount<=${Number.MAX_SAFE_INTEGER}
 AND h.created=m.created AND h.created<=l.created AND h.seq<l.seq
 AND m.resolved=l.created AND m.cost=l.amount AND m.owner=l.owner AND m.ceiling>=l.amount
 AND l.operation='end/' || m.id AND h.ref=m.id AND h.owner=m.owner AND h.kind='${CREDIT_EVENT.HOLD}' AND h.amount=m.ceiling
 AND ${atomic('cumulative')} AND ${atomic('deposit')}
 AND CAST(m.approved AS INTEGER)<=CAST(m.cumulative AS INTEGER) AND CAST(m.cumulative AS INTEGER)<=CAST(m.deposit AS INTEGER)`;
