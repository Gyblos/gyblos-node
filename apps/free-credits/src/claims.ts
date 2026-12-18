import { and, eq, sql } from 'drizzle-orm';

import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  FreeCreditError,
  signFreeCreditClaim,
  signFreeCreditGrant,
  verifyFreeCreditClaim,
  type FreeCreditClaimPayload,
  type FreeCreditGrantPayload,
} from '@gyblos/protocol/free-credit';
import {
  publicAddress,
  publicObject,
} from '@gyblos/protocol/public-validation';

import { tokenBudget } from './config';
import {
  CLAIM_STATUS,
  CREDIT_CODES,
  CREDIT_LIMITS,
  CREDIT_STATUS,
  DEVICE_POLL_STATUS,
} from './constants';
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

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, CREDIT_LIMITS.utcDayCharacters);
}

function accountIsOldEnough(
  createdAt: number,
  now: number,
  months: number,
): boolean {
  const current = new Date(now);
  const year = current.getUTCFullYear();
  const month = current.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cutoff = Date.UTC(
    year,
    month,
    Math.min(current.getUTCDate(), lastDay),
    current.getUTCHours(),
    current.getUTCMinutes(),
    current.getUTCSeconds(),
    current.getUTCMilliseconds(),
  );
  return createdAt <= cutoff;
}

function parseStartBody(body: unknown): string {
  const row = invalidRequestOnFailure(() => publicObject(body, ['buyer']));
  return invalidRequestOnFailure(() => publicAddress(row.buyer));
}

function parseCompleteBody(body: unknown): string {
  const row = invalidRequestOnFailure(() => publicObject(body, ['claimToken']));
  if (typeof row.claimToken !== 'string')
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  return row.claimToken;
}

async function verifiedClaim(
  deps: CreditsReady,
  claimToken: string,
): Promise<FreeCreditClaimPayload> {
  try {
    return await verifyFreeCreditClaim(claimToken, deps.config.grantPublicKey);
  } catch (error) {
    if (error instanceof FreeCreditError)
      refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.INVALID_CLAIM);
    throw error;
  }
}

export async function startClaim(deps: CreditsReady, body: unknown) {
  const buyer = parseStartBody(body);
  const device = await startDeviceFlow(deps.github, deps.config.githubClientId);
  const claimToken = await signFreeCreditClaim(
    { deviceCode: device.deviceCode, buyer },
    deps.signer,
    deps.config.grantPublicKey,
  );
  return {
    claimToken,
    userCode: device.userCode,
    verificationUri: device.verificationUri,
    expiresIn: device.expiresIn,
    interval: device.interval,
  };
}

export async function completeClaim(deps: CreditsReady, body: unknown) {
  const claim = await verifiedClaim(deps, parseCompleteBody(body));
  const poll = await pollDeviceFlow(
    deps.github,
    deps.config.githubClientId,
    claim.deviceCode,
    CREDIT_LIMITS.githubPollIntervalSeconds,
  );
  if (poll.status === DEVICE_POLL_STATUS.PENDING)
    return { status: CLAIM_STATUS.PENDING, interval: poll.interval };
  if (poll.status === DEVICE_POLL_STATUS.DENIED)
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.ACCESS_DENIED);
  if (poll.status === DEVICE_POLL_STATUS.EXPIRED)
    refuse(CREDIT_STATUS.GONE, CREDIT_CODES.DEVICE_CODE_EXPIRED);
  const account = await readAccount(deps.github, poll.accessToken);
  return grantFor(deps, account, claim.buyer);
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
    budgetTokens: tokenBudget(
      deps.config.grantValueUsdMicros,
      deps.config.tokenPriceUsdMicrosPerMillion,
    ),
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

async function claimHolds(
  db: CreditsDatabase,
  githubUserId: number,
  grantId: string,
): Promise<boolean> {
  const rows = await db
    .select({ grantId: creditClaims.grantId })
    .from(creditClaims)
    .where(eq(creditClaims.githubUserId, githubUserId))
    .limit(1);
  return rows.some((row) => row.grantId === grantId);
}

async function deleteGrant(db: CreditsDatabase, grantId: string) {
  await db.delete(creditGrants).where(eq(creditGrants.id, grantId));
}

async function discardGrant(db: CreditsDatabase, grantId: string, day: string) {
  await deleteGrant(db, grantId).catch(() => undefined);
  await releaseDailySlot(db, day).catch(() => undefined);
}

function granted(token: string, payload: FreeCreditGrantPayload) {
  return {
    status: CLAIM_STATUS.GRANTED,
    grant: token,
    expiresAt: payload.expiresAt,
  };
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
  const payload = grantPayload(deps, buyer);
  let token: string | null = null;
  try {
    token = await signFreeCreditGrant(
      payload,
      deps.signer,
      deps.config.grantPublicKey,
    );
    await insertGrant(db, payload, now);
    await insertClaim(db, account.id, payload.grantId, day, now);
    return granted(token, payload);
  } catch (error) {
    if (error instanceof ClaimConflict) {
      await discardGrant(db, payload.grantId, day);
      refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
    }
    const held = await claimHolds(db, account.id, payload.grantId).catch(
      () => null,
    );
    if (held === true && token !== null) return granted(token, payload);
    if (held === null) throw error;
    await discardGrant(db, payload.grantId, day);
    throw error;
  }
}
