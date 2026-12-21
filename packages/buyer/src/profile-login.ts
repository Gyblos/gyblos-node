import { boundedText } from '@gyblos/core/engine-http';
import { nodeKeySigner } from '@gyblos/node/roles';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_STATUS,
  buyerProofBytes,
  parseBuyerAuthError,
  parseBuyerDeviceStart,
  parseBuyerLogout,
  parseBuyerSession,
  parseBuyerSessionResult,
  BUYER_AUTH_ROUTES as ROUTES,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { bytesHex } from '@gyblos/protocol/public-validation';

import { PROFILE_DIAGNOSTICS } from './constants';
import type { BuyerProfile } from './profile-session';

export type SessionRequest = (
  route: (typeof ROUTES)[keyof typeof ROUTES],
  body: Readonly<Record<string, string | boolean>>,
  signal?: AbortSignal,
) => Promise<unknown>;

const REQUEST_MS = 30000;

export function sessionRequest(
  origin: string,
  buyerNodeId: string,
): SessionRequest {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || origin !== url.origin)
    throw new Error('Invalid authentication origin.');
  return async (route, body, signal) => {
    let data = body;
    if (
      route === ROUTES.CREDIT_STATUS ||
      route === ROUTES.CREDIT_CLAIM ||
      route === ROUTES.COMPLETE ||
      route === ROUTES.REFRESH ||
      route === ROUTES.RPC
    ) {
      const token =
        body[route === ROUTES.COMPLETE ? 'deviceToken' : 'refreshToken'];
      if (typeof token !== 'string') throw new Error('Invalid session token.');
      const sign = await nodeKeySigner(P2P_ROLES.BUYER);
      const proof = await sign(buyerProofBytes(route, buyerNodeId, token));
      data = { ...body, nodeProof: bytesHex(proof) };
    }
    const response = await fetch(new URL(route, url), {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)])
        : AbortSignal.timeout(REQUEST_MS),
    });
    const text = await boundedText(response, BUYER_AUTH_LIMITS.maxBodyBytes);
    const value: unknown = JSON.parse(text);
    if (!response.ok) throw new Error(parseBuyerAuthError(value));
    return value;
  };
}

interface DeviceLogin {
  now: () => number;
  wait: (ms: number) => Promise<void>;
  display: (uri: string, code: string) => void;
  confirm: (id: string) => Promise<boolean>;
}

export async function buyerSignIn(
  profile: BuyerProfile,
  buyerNodeId: string,
  request: SessionRequest,
  ui: DeviceLogin,
) {
  const previous = await profile.read();
  const start = parseBuyerDeviceStart(
    await request(ROUTES.START, { buyerNodeId }),
  );
  const deadline = ui.now() + start.expiresIn * BUYER_AUTH_LIMITS.msPerSecond;
  ui.display(start.verificationUri, start.userCode);
  let interval = start.interval;
  while (ui.now() + interval * BUYER_AUTH_LIMITS.msPerSecond < deadline) {
    await ui.wait(interval * BUYER_AUTH_LIMITS.msPerSecond);
    if (ui.now() >= deadline) break;
    const result = parseBuyerSessionResult(
      await request(ROUTES.COMPLETE, { deviceToken: start.deviceToken }),
    );
    if (result.status === BUYER_AUTH_STATUS.PENDING) {
      interval = result.interval;
      continue;
    }
    try {
      await profile.checked(result);
      const confirmed = !previous && (await ui.confirm(result.accountId));
      await profile.login(result, confirmed, { revision: previous?.revision });
      return result.accountId;
    } catch (error) {
      await request(ROUTES.LOGOUT, {
        refreshToken: result.refreshToken,
        all: false,
      })
        .then(parseBuyerLogout)
        .catch(() => profile.reportCleanup(PROFILE_DIAGNOSTICS.phases.REVOKE));
      throw error;
    }
  }
  throw new Error('Device code expired.');
}

export async function buyerSignOut(
  profile: BuyerProfile,
  all: boolean,
  request: SessionRequest,
) {
  const session = await profile.suspend(all);
  if (!session) {
    if (all) throw new Error('Global logout requires an active session.');
    return;
  }
  parseBuyerLogout(
    await request(ROUTES.LOGOUT, { refreshToken: session.refreshToken, all }),
  );
}

export async function renewBuyerSession(
  profile: BuyerProfile,
  request: SessionRequest,
  refreshToken: string,
) {
  return profile.withRefresh(refreshToken, async () => {
    const result = parseBuyerSession(
      await request(ROUTES.REFRESH, { refreshToken }),
    );
    await profile.rotate(refreshToken, result);
    return result;
  });
}

export async function currentBuyerSession(
  profile: BuyerProfile,
  request: SessionRequest,
) {
  const saved = await profile.read();
  if (!saved?.session) return undefined;
  if (await profile.renewable(Date.now()))
    return renewBuyerSession(profile, request, saved.session.refreshToken);
  return profile.checked(saved.session);
}
