import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerDeviceStart,
} from '@gyblos/protocol/buyer-auth';

import {
  AUTH_CAUSE,
  AUTH_DIAGNOSTIC,
  AUTH_HTTP,
  AUTH_PHASE,
  AUTH_FLOW as FLOW,
  GITHUB_DEVICE_ERRORS,
  type AuthCause,
  type AuthPhase,
} from './constants';
import {
  AuthRefusal,
  expired,
  readJson,
  statusCause,
  unavailable,
} from './http';

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface GithubDevice {
  github: GithubFetch;
  clientId: string;
}
function transportCause(error: unknown): AuthCause {
  return error instanceof DOMException && error.name === 'TimeoutError'
    ? AUTH_CAUSE.TIMEOUT
    : AUTH_CAUSE.NETWORK;
}
function githubCause(code: unknown): AuthCause {
  return (
    GITHUB_DEVICE_ERRORS.find((known) => known === code) ?? AUTH_CAUSE.OTHER
  );
}
const RESTRICTED_MESSAGE = /restricted/i;
function retryAfterOf(response: Response) {
  const value = response.headers.get('retry-after');
  return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
}
async function isRestricted(response: Response) {
  if (response.status !== AUTH_HTTP.RATE_LIMITED) return false;
  try {
    const data = await readJson(response, FLOW.githubMaxBytes, () =>
      unavailable(AUTH_PHASE.GITHUB_POLL, AUTH_CAUSE.BODY),
    );
    return (
      isRecord(data) &&
      typeof data.message === 'string' &&
      RESTRICTED_MESSAGE.test(data.message)
    );
  } catch {
    return false;
  }
}
async function refused(phase: AuthPhase, response: Response): Promise<never> {
  const cause = (await isRestricted(response))
    ? AUTH_CAUSE.RESTRICTED
    : statusCause(response.status);
  if (
    phase === AUTH_PHASE.GITHUB_START &&
    (cause === AUTH_CAUSE.RATE_LIMITED || cause === AUTH_CAUSE.RESTRICTED)
  ) {
    console.warn(AUTH_DIAGNOSTIC.THROTTLED, phase, cause);
    throw new AuthRefusal(
      ERROR.RATE_LIMITED,
      AUTH_HTTP.RATE_LIMITED,
      phase,
      cause,
    );
  }
  return unavailable(phase, cause, retryAfterOf(response));
}
async function exchange(
  deps: GithubDevice,
  phase: AuthPhase,
  url: string,
  request: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await deps.github(url, {
      ...request,
      redirect: 'manual',
      signal: AbortSignal.timeout(FLOW.githubTimeoutMs),
    });
  } catch (error) {
    return unavailable(phase, transportCause(error));
  }
  if (
    !response.ok &&
    !(url === FLOW.poll && response.status === AUTH_HTTP.INVALID)
  )
    return refused(phase, response);
  let data: unknown;
  try {
    data = await readJson(response, FLOW.githubMaxBytes, () =>
      unavailable(phase, AUTH_CAUSE.BODY),
    );
  } catch (error) {
    if (error instanceof AuthRefusal) throw error;
    return unavailable(phase, transportCause(error));
  }
  if (!isRecord(data) || (!response.ok && typeof data.error !== 'string'))
    return unavailable(phase, AUTH_CAUSE.BODY);
  return data;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function form(
  deps: GithubDevice,
  phase: AuthPhase,
  url: string,
  fields: Record<string, string>,
) {
  return exchange(deps, phase, url, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({ client_id: deps.clientId, ...fields }),
  });
}
function startOf(deviceToken: string, data: Record<string, unknown>) {
  try {
    return parseBuyerDeviceStart({
      deviceToken,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn: data.expires_in,
      interval: data.interval ?? FLOW.githubInterval,
    });
  } catch {
    return unavailable(AUTH_PHASE.GITHUB_START, AUTH_CAUSE.BODY);
  }
}
export async function begin(deps: GithubDevice, deviceToken: string) {
  const data = await form(deps, AUTH_PHASE.GITHUB_START, FLOW.start, {});
  if (
    typeof data.device_code !== 'string' ||
    !data.device_code ||
    data.device_code.length > LIMIT.maxBodyBytes
  )
    return unavailable(AUTH_PHASE.GITHUB_START, AUTH_CAUSE.BODY);
  const device = startOf(deviceToken, data);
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
  const data = await form(deps, AUTH_PHASE.GITHUB_POLL, FLOW.poll, {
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
    case 'incorrect_device_code':
      return expired();
    case undefined:
      break;
    default:
      return unavailable(AUTH_PHASE.GITHUB_POLL, githubCause(data.error));
  }
  if (typeof data.access_token !== 'string' || !data.access_token)
    return unavailable(AUTH_PHASE.GITHUB_POLL, AUTH_CAUSE.BODY);
  const account = await exchange(
    deps,
    AUTH_PHASE.GITHUB_PROFILE,
    FLOW.profile,
    {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: 'Bearer ' + data.access_token,
        'user-agent': 'Gyblos-Buyer-Auth',
      },
    },
  );
  if (
    typeof account.id !== 'number' ||
    !Number.isSafeInteger(account.id) ||
    account.id <= 0
  )
    return unavailable(AUTH_PHASE.GITHUB_PROFILE, AUTH_CAUSE.BODY);
  return {
    account: String(account.id),
    createdAt: accountCreatedAt(account.created_at),
  };
}
