import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerDeviceStart,
} from '@gyblos/protocol/buyer-auth';

import { AUTH_HTTP, AUTH_FLOW as FLOW } from './constants';
import { AuthRefusal, expired, readJson, unavailable } from './http';

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface GithubDevice {
  github: GithubFetch;
  clientId: string;
}
async function exchange(
  deps: GithubDevice,
  url: string,
  request: RequestInit,
): Promise<Record<string, unknown>> {
  const response = await deps.github(url, {
    ...request,
    redirect: 'manual',
    signal: AbortSignal.timeout(FLOW.githubTimeoutMs),
  });
  if (
    !response.ok &&
    !(url === FLOW.poll && response.status === AUTH_HTTP.INVALID)
  )
    return unavailable();
  const data = await readJson(response, FLOW.githubMaxBytes, unavailable);
  if (!isRecord(data) || (!response.ok && typeof data.error !== 'string'))
    return unavailable();
  return data;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function form(deps: GithubDevice, url: string, fields: Record<string, string>) {
  return exchange(deps, url, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({ client_id: deps.clientId, ...fields }),
  });
}
export async function begin(deps: GithubDevice, deviceToken: string) {
  const data = await form(deps, FLOW.start, {});
  if (
    typeof data.device_code !== 'string' ||
    !data.device_code ||
    data.device_code.length > LIMIT.maxBodyBytes
  )
    return unavailable();
  const device = parseBuyerDeviceStart({
    deviceToken,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: data.interval ?? FLOW.githubInterval,
  });
  return { device, code: data.device_code };
}
function accountCreatedAt(value: unknown) {
  if (typeof value !== 'string') return Number.NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return Number.NaN;
  const canonical = new Date(time).toISOString();
  return canonical === value || canonical.replace(/\.000Z$/u, 'Z') === value
    ? time
    : Number.NaN;
}

export async function poll(deps: GithubDevice, code: string, interval: number) {
  const data = await form(deps, FLOW.poll, {
    device_code: code,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  switch (data.error) {
    case 'authorization_pending':
      return { interval };
    case 'slow_down':
      return {
        interval: Math.min(interval + FLOW.slowdown, LIMIT.maxInterval),
      };
    case 'access_denied':
      throw new AuthRefusal(ERROR.DENIED, AUTH_HTTP.DENIED);
    case 'expired_token':
      return expired();
    case undefined:
      break;
    default:
      return unavailable();
  }
  if (typeof data.access_token !== 'string' || !data.access_token)
    return unavailable();
  const account = await exchange(deps, FLOW.profile, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: 'Bearer ' + data.access_token,
      'user-agent': 'Gyblos-Buyer-Auth',
    },
  });
  if (
    typeof account.id !== 'number' ||
    !Number.isSafeInteger(account.id) ||
    account.id <= 0
  )
    return unavailable();
  return {
    account: String(account.id),
    createdAt: accountCreatedAt(account.created_at),
  };
}
