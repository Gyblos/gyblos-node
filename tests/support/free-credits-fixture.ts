import { createCreditsApp, type CreditsDeps } from '@gyblos/free-credits/app';
import type { CreditConfig } from '@gyblos/free-credits/config';
import { CREDIT_DEFAULTS } from '@gyblos/free-credits/constants';
import { createD1Orm } from '@gyblos/free-credits/d1-client';
import {
  creditOfferDigest,
  signFreeCreditClaim,
} from '@gyblos/protocol/free-credit';
import type { Signer } from '@gyblos/protocol/signing';

import { buyer, grantKey, keyPair, seller } from './free-credit-protocol-keys';
import { createSqliteCreditsD1, type SqliteCreditsD1 } from './free-credits-d1';

export const T0 = 1_800_000_000_000;
export const ORIGIN = 'https://credits.gyblos.com';
export const CLIENT_IP = '203.0.113.9';
export const DAY_MS = 86_400_000;
export const OLD_ACCOUNT = '2026-01-01T00:00:00Z';
export const YOUNG_ACCOUNT = '2026-12-01T00:00:00Z';

export interface TestKeys {
  signer: Signer;
  address: string;
}

export { buyer, seller };
export const gyblos = grantKey;
const issuer = keyPair('44'.repeat(32));
export const otherSeller = keyPair(
  '2222222222222222222222222222222222222222222222222222222222222222',
);
export const stranger = keyPair(
  '3333333333333333333333333333333333333333333333333333333333333333',
);

export function config(overrides: Partial<CreditConfig> = {}): CreditConfig {
  return {
    allowsClaim: () => true,
    authPublicKey: issuer.address,
    grantPublicKey: gyblos.address,
    designatedSellers: CREDIT_DEFAULTS.models.map(() => seller.address),
    grantTtlDays: CREDIT_DEFAULTS.grantTtlDays,
    models: CREDIT_DEFAULTS.models,
    grantValueUsdMicros: CREDIT_DEFAULTS.grantValueUsdMicros,

    claimCap: CREDIT_DEFAULTS.claimCap,
    minAccountAgeMonths: CREDIT_DEFAULTS.minAccountAgeMonths,
    ...overrides,
  };
}

type RateLimiter = NonNullable<CreditsDeps['limiters']['ip']>;

export function limiter(allowed: boolean): RateLimiter {
  return { limit: async () => ({ success: allowed }) };
}

export interface FixtureOptions {
  config?: CreditConfig | null;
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
  const clock = { now: T0 };
  let counter = 0;
  const deps: CreditsDeps = {
    config: options.config === undefined ? config() : options.config,
    database: options.database === false ? null : createD1Orm(sqlite),
    signer: options.signer === undefined ? gyblos.signer : options.signer,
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
    terms: deps.config ?? config(),
    sqlite,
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
  const claimed = await credit.post('/v1/claims/complete', {
    claimToken: await loginClaim(credit, who, githubId),
  });
  if (claimed.status !== 200)
    throw new Error(`claim failed: ${claimed.status}`);
  return String(claimed.body.grant);
}

export async function loginClaim(
  credit: CreditsFixture,
  who = buyer,
  accountId = 101,
  createdAt = OLD_ACCOUNT,
  claim = true,
) {
  return signFreeCreditClaim(
    {
      claim,
      offerDigest: await creditOfferDigest(credit.terms),
      buyer: who.address,
      accountId,
      createdAt: Date.parse(createdAt),
      issuedAt: credit.clock.now,
    },
    issuer.signer,
  );
}
