import { getCookie } from 'hono/cookie';

import { isReference } from '@gyblos/sdk-analytics';

import { LOGIN_EXIT, PATHS, PRODUCT, STATUS } from '../constants';
import type { Scope } from './auth';
import { flowCookie } from './consent-reference';
import type { GatewayPorts } from './types';

function failure(context: Scope) {
  const { path, method } = context.req;
  if (context.get('login')) return;
  if (path === PATHS.githubCallback && method === 'GET') {
    const params = new URL(context.req.url).searchParams;
    const declined =
      params.get('error') === 'access_denied' &&
      !params.has('code') &&
      params.getAll('error').length === 1 &&
      params.getAll('state').length === 1 &&
      params.get('state');
    return declined ? LOGIN_EXIT.declined : LOGIN_EXIT.failed;
  }
  if (path !== PATHS.login || method !== 'POST') return;
  switch (context.res.status) {
    case STATUS.ACCEPTED:
      return;
    case STATUS.OK:
      return LOGIN_EXIT.cancelled;
    case STATUS.AUTH:
      return LOGIN_EXIT.expired;
    case STATUS.FORBIDDEN:
      return LOGIN_EXIT.denied;
    default:
      return LOGIN_EXIT.failed;
  }
}
export function recordExit(
  context: Scope,
  key: string | null,
  waitUntil: NonNullable<GatewayPorts['waitUntil']>,
) {
  const reason = failure(context);
  if (!reason) return;
  const flow = getCookie(context, flowCookie(context));
  const attempt = context.get('attempt');
  if (!key || !isReference(flow) || !attempt) return;
  const now = Date.now();
  const db = context.env.DB;
  waitUntil(
    attempt(flow)
      .then((id) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO product_exits(id,reason) SELECT l.id,? FROM product_logins l JOIN product_visits v ON l.visit=v.visit
 WHERE l.id=? AND v.token=? AND v.person IS NULL AND v.started>? AND l.started>? AND l.started<=? AND l.completed IS NULL`,
          )
          .bind(
            reason,
            id,
            key,
            now - PRODUCT.retention,
            now - PRODUCT.flow,
            now,
          )
          .run(),
      )
      .catch(() => undefined),
  );
}
