import {
  createPrivateKey,
  createPublicKey,
  sign as opensslSign,
} from 'node:crypto';

import { createCreditsApp, type CreditsDeps } from '@gyblos/free-credits/app';
import type { CreditConfig } from '@gyblos/free-credits/config';
import { CREDIT_DEFAULTS } from '@gyblos/free-credits/constants';
import { createD1Orm } from '@gyblos/free-credits/d1-client';
import type { Signer } from '@gyblos/protocol/signing';

import { createSqliteCreditsD1, type SqliteCreditsD1 } from './free-credits-d1';

export const T0 = 1_800_000_000_000;
export const ORIGIN = 'https://credits.gyblos.com';
export const CLIENT_IP = '203.0.113.9';
export const DAY_MS = 86_400_000;
export const OLD_ACCOUNT = '2026-01-01T00:00:00Z';
export const YOUNG_ACCOUNT = '2026-12-01T00:00:00Z';
const GITHUB_TOKEN = 'gho_synthetic_test_token';
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export interface TestKeys {
  signer: Signer;
  address: string;
}

function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = '';
  while (value > 0n) {
    text = BASE58[Number(value % 58n)]! + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text;
}

export function keyPair(seedHex: string): TestKeys {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  }) as Buffer;
  return {
    signer: async (bytes) =>
      new Uint8Array(opensslSign(null, bytes, privateKey)),
    address: base58Encode(new Uint8Array(spki.subarray(-32))),
  };
}

export const gyblos = keyPair(
  '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
);
export const buyer = keyPair(
  '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
);
export const seller = keyPair(
  '1111111111111111111111111111111111111111111111111111111111111111',
);
export const otherSeller = keyPair(
  '2222222222222222222222222222222222222222222222222222222222222222',
);
export const stranger = keyPair(
  '3333333333333333333333333333333333333333333333333333333333333333',
);

export function config(overrides: Partial<CreditConfig> = {}): CreditConfig {
  return {
    githubClientId: 'Iv1.synthetic',
    grantPublicKey: gyblos.address,
    designatedSellers: [seller.address],
    tokenPriceUsdMicrosPerMillion: 5_000_000,
    grantValueUsdMicros: CREDIT_DEFAULTS.grantValueUsdMicros,
    grantTtlMs: CREDIT_DEFAULTS.grantTtlDays * DAY_MS,
    dailyClaimCap: CREDIT_DEFAULTS.dailyClaimCap,
    minAccountAgeMonths: CREDIT_DEFAULTS.minAccountAgeMonths,
    ...overrides,
  };
}

export interface GithubState {
  pendingPolls: number;
  outcome: 'token' | 'denied' | 'expired';
  userId: number;
  createdAt: string;
  unavailable: boolean;
  calls: Array<{
    url: string;
    method: string;
    body: string;
    authorization: string | null;
  }>;
}

export function githubFake(overrides: Partial<GithubState> = {}) {
  const state: GithubState = {
    pendingPolls: 0,
    outcome: 'token',
    userId: 101,
    createdAt: OLD_ACCOUNT,
    unavailable: false,
    calls: [],
    ...overrides,
  };
  const fetchFake = async (
    url: string,
    init: RequestInit = {},
  ): Promise<Response> => {
    const headers = new Headers(init.headers);
    state.calls.push({
      url,
      method: init.method ?? 'GET',
      body:
        init.body instanceof URLSearchParams
          ? init.body.toString()
          : typeof init.body === 'string'
            ? init.body
            : '',
      authorization: headers.get('authorization'),
    });
    if (state.unavailable) throw new TypeError('github unreachable');
    if (url.startsWith('https://github.com/login/device/code'))
      return Response.json({
        device_code: 'device-synthetic',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      if (state.pendingPolls > 0) {
        state.pendingPolls -= 1;
        return Response.json({ error: 'authorization_pending' });
      }
      if (state.outcome === 'denied')
        return Response.json({ error: 'access_denied' });
      if (state.outcome === 'expired')
        return Response.json({ error: 'expired_token' });
      return Response.json({
        access_token: GITHUB_TOKEN,
        token_type: 'bearer',
        scope: '',
      });
    }
    if (url === 'https://api.github.com/user') {
      if (headers.get('authorization') !== `Bearer ${GITHUB_TOKEN}`)
        return Response.json({ message: 'Bad credentials' }, { status: 401 });
      return Response.json({ id: state.userId, created_at: state.createdAt });
    }
    return new Response('not found', { status: 404 });
  };
  return { state, fetch: fetchFake };
}

type RateLimiter = NonNullable<CreditsDeps['limiters']['ip']>;

export function limiter(allowed: boolean): RateLimiter {
  return { limit: async () => ({ success: allowed }) };
}

export interface FixtureOptions {
  config?: CreditConfig | null;
  github?: ReturnType<typeof githubFake>;
  ipLimiter?: RateLimiter | null;
  grantLimiter?: RateLimiter | null;
  signer?: Signer | null;
  database?: boolean;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

export function fixture(options: FixtureOptions = {}) {
  const sqlite: SqliteCreditsD1 = createSqliteCreditsD1();
  const github = options.github ?? githubFake();
  const clock = { now: T0 };
  let counter = 0;
  const deps: CreditsDeps = {
    config: options.config === undefined ? config() : options.config,
    database: options.database === false ? null : createD1Orm(sqlite),
    signer: options.signer === undefined ? gyblos.signer : options.signer,
    github: github.fetch,
    limiters: {
      ip: options.ipLimiter === undefined ? limiter(true) : options.ipLimiter,
      grant:
        options.grantLimiter === undefined
          ? limiter(true)
          : options.grantLimiter,
    },
    now: () => clock.now,
    randomHex: (bytes) => (++counter).toString(16).padStart(bytes * 2, '0'),
  };
  const app = createCreditsApp(deps);
  async function call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    init: { headers?: Record<string, string>; origin?: string } = {},
  ): Promise<Reply> {
    const response = await app.request(`${init.origin ?? ORIGIN}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': CLIENT_IP,
        ...init.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : {} };
  }
  return {
    app,
    sqlite,
    github,
    clock,
    call,
    post: (path: string, body?: unknown, init?: Parameters<typeof call>[3]) =>
      call('POST', path, body, init),
    dump(table: string): Array<Record<string, unknown>> {
      return sqlite.raw.prepare(`SELECT * FROM ${table}`).all() as Array<
        Record<string, unknown>
      >;
    },
  };
}

export type CreditsFixture = ReturnType<typeof fixture>;

export async function claimGrant(
  credit: CreditsFixture,
  who: TestKeys,
  githubId: number,
): Promise<string> {
  credit.github.state.userId = githubId;
  const started = await credit.post('/v1/claims/start');
  const deviceCode = String(started.body.deviceCode);
  const claimed = await credit.post('/v1/claims/complete', {
    deviceCode,
    buyer: who.address,
  });
  if (claimed.status !== 200)
    throw new Error(`claim failed: ${claimed.status}`);
  return String(claimed.body.grant);
}
