import { and, eq, sql } from 'drizzle-orm';

import { FREE_CREDIT, V2_PRICING } from '@gyblos/protocol/constants';
import {
  signFreeCreditGrant,
  type FreeCreditGrantPayload,
} from '@gyblos/protocol/free-credit';
import {
  publicAddress,
  publicObject,
} from '@gyblos/protocol/public-validation';

import type { CreditConfig } from './config';
import { CREDIT_CODES, CREDIT_LIMITS, CREDIT_STATUS } from './constants';
import type { CreditsDatabase } from './d1-client';
import type { CreditsReady } from './deps';
import {
  pollDeviceFlow,
  readAccount,
  startDeviceFlow,
  type GithubAccount,
} from './github';
import { invalidRequestOnFailure, refuse } from './http';
import { creditClaims, creditDailyClaims, creditGrants } from './schema';

class ClaimConflict extends Error {}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, CREDIT_LIMITS.utcDayCharacters);
}

export function accountIsOldEnough(
  createdAt: number,
  now: number,
  months: number,
): boolean {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return createdAt <= cutoff.getTime();
}

export function tokenBudget(config: CreditConfig): number {
  return Math.floor(
    (config.grantValueUsdMicros * V2_PRICING.tokensPerUnit) /
      config.tokenPriceUsdMicrosPerMillion,
  );
}

function parseCompleteBody(body: unknown): {
  deviceCode: string;
  buyer: string;
} {
  const row = invalidRequestOnFailure(() =>
    publicObject(body, ['deviceCode', 'buyer']),
  );
  const { deviceCode } = row;
  if (
    typeof deviceCode !== 'string' ||
    deviceCode === '' ||
    deviceCode.length > CREDIT_LIMITS.maxDeviceCodeCharacters
  )
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  const buyer = invalidRequestOnFailure(() => publicAddress(row.buyer));
  return { deviceCode, buyer };
}

export async function startClaim(deps: CreditsReady) {
  const device = await startDeviceFlow(deps.github, deps.config.githubClientId);
  return {
    deviceCode: device.deviceCode,
    userCode: device.userCode,
    verificationUri: device.verificationUri,
    expiresIn: device.expiresIn,
    interval: device.interval,
  };
}

export async function completeClaim(deps: CreditsReady, body: unknown) {
  const { deviceCode, buyer } = parseCompleteBody(body);
  const poll = await pollDeviceFlow(
    deps.github,
    deps.config.githubClientId,
    deviceCode,
    CREDIT_LIMITS.githubPollIntervalSeconds,
  );
  if (poll.status === 'pending')
    return { status: 'pending', interval: poll.interval };
  if (poll.status === 'denied')
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.ACCESS_DENIED);
  if (poll.status === 'expired')
    refuse(CREDIT_STATUS.GONE, CREDIT_CODES.DEVICE_CODE_EXPIRED);
  const account = await readAccount(deps.github, poll.accessToken);
  return grantFor(deps, account, buyer);
}

async function hasClaim(db: CreditsDatabase, githubUserId: number) {
  const rows = await db
    .select({ id: creditClaims.githubUserId })
    .from(creditClaims)
    .where(eq(creditClaims.githubUserId, githubUserId))
    .limit(1);
  return rows.length > 0;
}

async function takeDailySlot(
  db: CreditsDatabase,
  day: string,
  cap: number,
): Promise<boolean> {
  const rows = await db
    .insert(creditDailyClaims)
    .values({ day, claims: 1 })
    .onConflictDoUpdate({
      target: creditDailyClaims.day,
      set: { claims: sql`${creditDailyClaims.claims} + 1` },
      setWhere: sql`${creditDailyClaims.claims} < ${cap}`,
    })
    .returning({ claims: creditDailyClaims.claims });
  return rows.length === 1;
}

async function releaseDailySlot(db: CreditsDatabase, day: string) {
  await db
    .update(creditDailyClaims)
    .set({ claims: sql`${creditDailyClaims.claims} - 1` })
    .where(
      and(eq(creditDailyClaims.day, day), sql`${creditDailyClaims.claims} > 0`),
    );
}

function grantPayload(
  deps: CreditsReady,
  buyer: string,
): FreeCreditGrantPayload {
  const issuedAt = deps.now();
  return {
    version: FREE_CREDIT.version,
    grantId: deps.randomHex(FREE_CREDIT.idBytes),
    buyer,
    budgetTokens: tokenBudget(deps.config),
    valueUsdMicros: deps.config.grantValueUsdMicros,
    priceUsdMicrosPerMillionTokens: deps.config.tokenPriceUsdMicrosPerMillion,
    issuedAt,
    expiresAt: issuedAt + deps.config.grantTtlMs,
  };
}

async function insertGrant(
  db: CreditsDatabase,
  payload: FreeCreditGrantPayload,
  createdAt: number,
) {
  await db.insert(creditGrants).values({
    id: payload.grantId,
    buyer: payload.buyer,
    budgetTokens: payload.budgetTokens,
    remainingTokens: payload.budgetTokens,
    expiresAt: payload.expiresAt,
    createdAt,
  });
}

async function insertClaim(
  db: CreditsDatabase,
  githubUserId: number,
  grantId: string,
  day: string,
  createdAt: number,
) {
  const rows = await db
    .insert(creditClaims)
    .values({ githubUserId, grantId, claimedDay: day, createdAt })
    .onConflictDoNothing()
    .returning({ id: creditClaims.githubUserId });
  if (rows.length !== 1) throw new ClaimConflict();
}

async function deleteGrant(db: CreditsDatabase, grantId: string) {
  await db.delete(creditGrants).where(eq(creditGrants.id, grantId));
}

async function grantFor(
  deps: CreditsReady,
  account: GithubAccount,
  buyer: string,
) {
  const now = deps.now();
  if (
    !accountIsOldEnough(account.createdAt, now, deps.config.minAccountAgeMonths)
  )
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.ACCOUNT_TOO_NEW);
  const db = deps.database;
  if (await hasClaim(db, account.id))
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
  const day = utcDay(now);
  if (!(await takeDailySlot(db, day, deps.config.dailyClaimCap)))
    refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.DAILY_LIMIT_REACHED);
  let insertedGrantId: string | null = null;
  try {
    const payload = grantPayload(deps, buyer);
    const token = await signFreeCreditGrant(
      payload,
      deps.signer,
      deps.config.grantPublicKey,
    );
    await insertGrant(db, payload, now);
    insertedGrantId = payload.grantId;
    await insertClaim(db, account.id, payload.grantId, day, now);
    return { status: 'granted', grant: token, expiresAt: payload.expiresAt };
  } catch (error) {
    if (insertedGrantId !== null)
      await deleteGrant(db, insertedGrantId).catch(() => undefined);
    await releaseDailySlot(db, day).catch(() => undefined);
    if (error instanceof ClaimConflict)
      refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
    throw error;
  }
}
