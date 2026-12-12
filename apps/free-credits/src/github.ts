import {
  CREDIT_LIMITS,
  CREDIT_STATUS,
  DEVICE_POLL_STATUS,
  GITHUB,
  GITHUB_DEVICE_ERRORS,
} from './constants';
import { isRecord } from './records';

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePoll =
  | { status: typeof DEVICE_POLL_STATUS.PENDING; interval: number }
  | { status: typeof DEVICE_POLL_STATUS.AUTHORIZED; accessToken: string }
  | { status: typeof DEVICE_POLL_STATUS.DENIED }
  | { status: typeof DEVICE_POLL_STATUS.EXPIRED };

export interface GithubAccount {
  id: number;
  createdAt: number;
}

export class GithubUnavailableError extends Error {
  constructor() {
    super('github unavailable');
    this.name = 'GithubUnavailableError';
  }
}

function unavailable(): never {
  throw new GithubUnavailableError();
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return unavailable();
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '') return unavailable();
  return value;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    return unavailable();
  return value;
}

async function postForm(
  fetcher: GithubFetch,
  url: string,
  fields: Record<string, string>,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  } catch {
    return unavailable();
  }
  if (!response.ok && response.status !== CREDIT_STATUS.BAD_REQUEST)
    return unavailable();
  try {
    return await response.json();
  } catch {
    return unavailable();
  }
}

export async function startDeviceFlow(
  fetcher: GithubFetch,
  clientId: string,
): Promise<DeviceCode> {
  const body = record(
    await postForm(fetcher, GITHUB.DEVICE_CODE_URL, { client_id: clientId }),
  );
  return {
    deviceCode: text(body.device_code),
    userCode: text(body.user_code),
    verificationUri: text(body.verification_uri),
    expiresIn: positiveInteger(body.expires_in),
    interval: positiveInteger(
      body.interval ?? CREDIT_LIMITS.githubPollIntervalSeconds,
    ),
  };
}

export async function pollDeviceFlow(
  fetcher: GithubFetch,
  clientId: string,
  deviceCode: string,
  interval: number,
): Promise<DevicePoll> {
  const body = record(
    await postForm(fetcher, GITHUB.ACCESS_TOKEN_URL, {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: GITHUB.DEVICE_GRANT_TYPE,
    }),
  );
  if (body.access_token !== undefined)
    return {
      status: DEVICE_POLL_STATUS.AUTHORIZED,
      accessToken: text(body.access_token),
    };
  switch (body.error) {
    case GITHUB_DEVICE_ERRORS.AUTHORIZATION_PENDING:
      return { status: DEVICE_POLL_STATUS.PENDING, interval };
    case GITHUB_DEVICE_ERRORS.SLOW_DOWN:
      return {
        status: DEVICE_POLL_STATUS.PENDING,
        interval: interval + CREDIT_LIMITS.githubSlowDownSeconds,
      };
    case GITHUB_DEVICE_ERRORS.ACCESS_DENIED:
      return { status: DEVICE_POLL_STATUS.DENIED };
    case GITHUB_DEVICE_ERRORS.EXPIRED_TOKEN:
      return { status: DEVICE_POLL_STATUS.EXPIRED };
    default:
      return unavailable();
  }
}

export async function readAccount(
  fetcher: GithubFetch,
  accessToken: string,
): Promise<GithubAccount> {
  let response: Response;
  try {
    response = await fetcher(GITHUB.USER_URL, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${accessToken}`,
        'user-agent': GITHUB.USER_AGENT,
      },
      redirect: 'manual',
    });
  } catch {
    return unavailable();
  }
  if (!response.ok) return unavailable();
  const body = record(await response.json().catch(unavailable));
  const createdAt = Date.parse(text(body.created_at));
  if (!Number.isFinite(createdAt)) return unavailable();
  return { id: positiveInteger(body.id), createdAt };
}
