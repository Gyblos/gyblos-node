import { EVENT } from '@gyblos/sdk-analytics';

import { PLAYGROUND, RESULT } from '../constants';
import { postedCredit } from './posted-credit';

export const sources = [
  [
    EVENT.VISIT,
    'JOIN product_visits v ON v.person=m.person',
    'v.visit',
    'max(m.since,v.started)',
    '1',
  ],
  [EVENT.SIGNUP, '', 'u.id', 'u.created_at', '1'],
  [
    EVENT.SESSION,
    'JOIN session s ON s.user_id=u.id',
    's.id',
    's.created_at',
    '1',
  ],
  [
    EVENT.KEY,
    'JOIN apikey k ON k.reference_id=u.id JOIN key_policy p ON p.id=k.id',
    'k.id',
    'k.created_at',
    '1',
  ],
  [
    EVENT.REVOKED,
    'JOIN apikey k ON k.reference_id=u.id JOIN key_policy p ON p.id=k.id',
    'k.id',
    'p.revoked',
    '1',
  ],
  [
    EVENT.ORDER,
    'JOIN credit_orders o ON o.owner=u.id',
    'o.id',
    'o.created',
    '1',
  ],
  [
    EVENT.CREDIT,
    'JOIN credit_ledger l ON l.owner=u.id JOIN credit_orders o ON o.owner=l.owner AND o.id=l.ref',
    'l.ref',
    'l.created',
    postedCredit,
  ],
] as const;

export const scope =
  "u.name IN (SELECT value FROM json_each(?) WHERE type='text')";
export const usage = {
  name: `CASE WHEN r.key_id='${PLAYGROUND}' THEN '${EVENT.PLAYED}' ELSE '${EVENT.EXTERNAL}' END`,
  time: 'r.started+r.latency',
  valid: `r.started>=m.since AND r.latency>=0 AND r.status='${RESULT.OK}'`,
} as const;
