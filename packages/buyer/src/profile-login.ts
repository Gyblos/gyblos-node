import { setTimeout as delay } from 'node:timers/promises';

import { LOGIN_REFRESH_EARLY_MS } from '@gyblos/config/desktop-login';
import { boundedText } from '@gyblos/core/engine-http';
import { nodeKeySigner } from '@gyblos/node/roles';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_STATUS,
  BUYER_AUTH_ERRORS as ERROR,
  parseBuyerAuthError,
  parseBuyerDeviceStart,
  parseBuyerLogout,
  parseBuyerSession,
  parseBuyerSessionResult,
  BUYER_AUTH_ROUTES as ROUTES,
  signBuyerProof,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { PROFILE_DIAGNOSTICS } from './constants';
import type { BuyerProfile } from './profile-session';

export type SessionRequest = (
  route: (typeof ROUTES)[keyof typeof ROUTES],
  body: Readonly<Record<string, string | boolean>>,
  signal?: AbortSignal,
) => Promise<unknown>;

const REQUEST_MS = 30000;
const REFRESH_POLL_MS = 100;

const SIGN_IN_RETRY = {
  maxDelaySeconds: 30,
  rateLimitStatus: 429,
  serverErrorStatus: 500,
  startAttempts: 3,
  startDelaySeconds: 5,
} as const;

async function transfer(url: URL, body: string, signal?: AbortSignal) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)])
        : AbortSignal.timeout(REQUEST_MS),
    });
    return {
      response,
      text: await boundedText(response, BUYER_AUTH_LIMITS.maxBodyBytes),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(ERROR.UNAVAILABLE);
  }
}

function refusal(status: number, text: string) {
  try {
    const value: unknown = JSON.parse(text);
    return parseBuyerAuthError(value);
  } catch (error) {
    if (status === SIGN_IN_RETRY.rateLimitStatus) return ERROR.RATE_LIMITED;
    if (status >= SIGN_IN_RETRY.serverErrorStatus) return ERROR.UNAVAILABLE;
    throw error;
  }
}

function transientSignInFailure(error: unknown) {
  return (
    error instanceof Error &&
    (error.message === ERROR.UNAVAILABLE ||
      error.message === ERROR.RATE_LIMITED)
  );
}

function retryDelay(interval: number, failures: number) {
  const ceiling = Math.max(SIGN_IN_RETRY.maxDelaySeconds, interval);
  return Math.min(ceiling, interval * 2 ** failures);
}

async function startDevice(
  request: SessionRequest,
  buyerNodeId: string,
  wait: (ms: number) => Promise<void>,
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return parseBuyerDeviceStart(
        await request(ROUTES.START, { buyerNodeId }),
      );
    } catch (error) {
      if (
        !transientSignInFailure(error) ||
        attempt >= SIGN_IN_RETRY.startAttempts
      )
        throw error;
      await wait(
        retryDelay(SIGN_IN_RETRY.startDelaySeconds, attempt - 1) *
          BUYER_AUTH_LIMITS.msPerSecond,
      );
    }
  }
}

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
      const nodeProof = await signBuyerProof(route, buyerNodeId, token, sign);
      data = { ...body, nodeProof };
    }
    const { response, text } = await transfer(
      new URL(route, url),
      JSON.stringify(data),
      signal,
    );
    if (!response.ok) throw new Error(refusal(response.status, text));
    const value: unknown = JSON.parse(text);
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
  const start = await startDevice(request, buyerNodeId, ui.wait);
  const deadline = ui.now() + start.expiresIn * BUYER_AUTH_LIMITS.msPerSecond;
  ui.display(start.verificationUri, start.userCode);
  let interval = start.interval;
  let failures = 0;
  for (;;) {
    const delay = failures ? retryDelay(interval, failures) : interval;
    if (ui.now() + delay * BUYER_AUTH_LIMITS.msPerSecond >= deadline) break;
    await ui.wait(delay * BUYER_AUTH_LIMITS.msPerSecond);
    if (ui.now() >= deadline) break;
    let reply: unknown;
    try {
      reply = await request(ROUTES.COMPLETE, {
        deviceToken: start.deviceToken,
      });
    } catch (error) {
      if (!transientSignInFailure(error)) throw error;
      failures += 1;
      continue;
    }
    failures = 0;
    const result = parseBuyerSessionResult(reply);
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
  throw new Error(ERROR.EXPIRED);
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

export async function scheduledBuyerSession(
  profile: BuyerProfile,
  request: SessionRequest,
  now: () => number,
) {
  const saved = await profile.read();
  if (!saved?.session) return undefined;
  if (saved.session.expiresAt - now() > LOGIN_REFRESH_EARLY_MS)
    return profile.checked(saved.session);
  const { refreshToken } = saved.session;
  try {
    return await renewBuyerSession(profile, request, refreshToken);
  } catch (error) {
    const deadline = AbortSignal.timeout(REQUEST_MS);
    while (await profile.refreshInProgress())
      await delay(REFRESH_POLL_MS, undefined, { signal: deadline });
    const latest = await profile.read();
    if (
      !latest?.session ||
      latest.revision !== saved.revision ||
      latest.accountId !== saved.accountId
    )
      throw error;
    if (latest.session.refreshToken !== refreshToken)
      return profile.checked(latest.session);
    if (
      error instanceof Error &&
      (error.message === ERROR.UNAUTHORIZED ||
        error.message === ERROR.EXPIRED ||
        error.message === ERROR.DENIED)
    ) {
      await profile.suspend(false, { revision: saved.revision, refreshToken });
      return undefined;
    }
    throw error;
  }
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
