import { CREDIT_EVENT, CREDITS } from '../constants';
import { topupPrefix } from './ledger';

export const posting = `l.operation='${topupPrefix}'||o.id`;
export const postedCredit = `${posting} AND l.kind='${CREDIT_EVENT.TOPUP}' AND l.ref=o.id AND l.owner=o.owner
 AND typeof(o.cents)='integer' AND o.cents>0 AND l.amount=o.cents*${CREDITS.microsPerCent}
 AND length(trim(l.proof))>0 AND l.created>=o.created`;
