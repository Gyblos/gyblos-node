import { CREDIT_RESERVATION_STATES } from './constants';

const { RESERVED, REPORTED } = CREDIT_RESERVATION_STATES;
export const validGrant = `typeof(g.created_at)='integer' AND g.created_at>=0
 AND (SELECT count(*)=1 AND min(created_at)=g.created_at FROM credit_claims WHERE grant_id=g.id)
 AND typeof(g.expires_at)='integer' AND g.expires_at>g.created_at AND g.expires_at<=${Number.MAX_SAFE_INTEGER}
 AND typeof(g.budget_usd_micros)='integer' AND g.budget_usd_micros BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
 AND typeof(g.remaining_usd_micros)='integer' AND g.remaining_usd_micros BETWEEN 0 AND g.budget_usd_micros
 AND coalesce(min(coalesce(
 typeof(r.created_at)='integer' AND typeof(r.updated_at)='integer'
 AND r.created_at>=g.created_at AND r.created_at<g.expires_at
 AND r.updated_at BETWEEN r.created_at AND ${Number.MAX_SAFE_INTEGER}
 AND typeof(r.reserved_usd_micros)='integer' AND r.reserved_usd_micros BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
 AND ((r.state='${RESERVED}' AND r.actual_usd_micros IS NULL)
 OR (r.state='${REPORTED}' AND typeof(r.actual_usd_micros)='integer' AND r.actual_usd_micros BETWEEN 0 AND r.reserved_usd_micros)),0))
 FILTER(WHERE r.id IS NOT NULL),1)`;
