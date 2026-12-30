import { WELCOME_STATUS as W } from '@gyblos/config/desktop-login';

import { ACTIVITY as A, HOST, LIMITS, type Activity } from '../constants';
import type { Scope } from './auth';
import { eligible } from './consent';
import { connect, disconnect } from './manage';
import { backgroundSignal } from './signals';
import type { GatewayPorts, Principal } from './types';

export function activity(
  context: Scope,
  ports: GatewayPorts,
  user: Principal,
  kind: Activity,
) {
  if (context.req.header('sec-gpc') === '1') return;
  const bindings = context.env;
  const {
    owner,
    account: { id },
  } = user;
  const now = Date.now();
  backgroundSignal(bindings, ports, async () => {
    if (!eligible(bindings, id)) return;
    await bindings.DB.prepare(
      `INSERT INTO product_activities(owner,day,kind,total)
 SELECT owner,?,?,1 FROM product_members WHERE owner=? AND since<=?
 ON CONFLICT(owner,day,kind) DO UPDATE SET total=total+1`,
    )
      .bind(now - (now % LIMITS.day), kind, owner, now)
      .run();
  });
}
export function claimResult(state: unknown, existing: unknown) {
  switch (state) {
    case W.GRANTED:
      return existing === true
        ? A.existing
        : existing === false
          ? A.granted
          : A.returned;
    case W.YOUNG:
      return A.young;
    case W.EXPIRED:
      return A.expired;
    case W.OTHER:
      return A.other;
    case W.FULL:
      return A.full;
    case HOST.disabled:
      return A.disabled;
    default:
      return A.unavailable;
  }
}
export async function connection(
  context: Scope,
  ports: GatewayPorts,
  user: Principal,
  remove: boolean,
) {
  try {
    const response = await (remove ? disconnect : connect)(context, user);
    activity(context, ports, user, remove ? A.removed : A.saved);
    return response;
  } catch (error) {
    activity(context, ports, user, remove ? A.removeFailed : A.saveFailed);
    throw error;
  }
}
