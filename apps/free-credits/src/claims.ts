import { and, eq, sql } from 'drizzle-orm';

import { FREE_CREDIT, FREE_CREDIT_CODES } from '@gyblos/protocol/constants';
import {
  CLAIM_STATUS,
  creditOfferDigest,
  FreeCreditError,
  signFreeCreditGrant,
  verifyFreeCreditClaim,
  type FreeCreditClaimPayload,
  type FreeCreditGrantPayload,
} from '@gyblos/protocol/free-credit';
import { publicObject } from '@gyblos/protocol/public-validation';
import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

import { CREDIT_CODES, CREDIT_LIMITS, CREDIT_STATUS } from './constants';
import type { CreditsDatabase } from './d1-client';
import type { CreditsReady } from './deps';
import { invalidRequestOnFailure, refuse } from './http';
import { creditClaims, creditGrants } from './schema';

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, CREDIT_LIMITS.utcDayCharacters);
}

function accountIsOldEnough(
  createdAt: number,
  now: number,
  months: number,
): boolean {
  const created = new Date(createdAt);
  const year = created.getUTCFullYear();
  const month = created.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const anniversary = Date.UTC(
    year,
    month,
    Math.min(created.getUTCDate(), lastDay),
    created.getUTCHours(),
    created.getUTCMinutes(),
    created.getUTCSeconds(),
    created.getUTCMilliseconds(),
  );
  return now >= anniversary;
}

function parseCompleteBody(body: unknown): string {
  const row = invalidRequestOnFailure(() => publicObject(body, ['claimToken']));
  if (typeof row.claimToken !== 'string')
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  return row.claimToken;
}

async function signedClaim(claimToken: string, publicKey: string) {
  try {
    return await verifyFreeCreditClaim(claimToken, publicKey);
  } catch (error) {
    if (!(error instanceof FreeCreditError)) throw error;
    if (error.code === FREE_CREDIT_CODES.SIGNATURE) return undefined;
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.INVALID_CLAIM);
  }
}

async function verifiedClaim(deps: CreditsReady, claimToken: string) {
  const { authPublicKey, gateway } = deps.config;
  const desktop = await signedClaim(claimToken, authPublicKey);
  if (desktop && !gateway?.buyers.has(desktop.buyer))
    return { claim: desktop, limitKey: 'node:' + desktop.buyer };
  if (!desktop && gateway) {
    const shared = await signedClaim(claimToken, gateway.publicKey);
    if (shared && gateway.buyers.has(shared.buyer))
      return { claim: shared, limitKey: 'gateway:' + shared.accountId };
  }
  refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.INVALID_CLAIM);
}

export async function completeClaim(
  deps: CreditsReady,
  body: unknown,
  serviceLimiter: RateLimiter | undefined,
) {
  const { claim, limitKey } = await verifiedClaim(
    deps,
    parseCompleteBody(body),
  );
  const age = deps.now() - claim.issuedAt;
  if (
    age < 0 ||
    age >= FREE_CREDIT.claimLifetimeMs ||
    claim.createdAt > claim.issuedAt ||
    claim.offerDigest !== (await creditOfferDigest(deps.config))
  )
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.INVALID_CLAIM);
  if (!deps.config.allowsClaim(claim.accountId))
    refuse(CREDIT_STATUS.SERVICE_UNAVAILABLE, CREDIT_CODES.UNAVAILABLE);
  if (serviceLimiter && !(await allowed(serviceLimiter, limitKey)))
    refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.RATE_LIMITED);
  if (
    !accountIsOldEnough(
      claim.createdAt,
      claim.issuedAt,
      deps.config.minAccountAgeMonths,
    )
  )
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.ACCOUNT_TOO_NEW);
  if (!claim.claim) return inspectCredit(deps, claim);
  return grantFor(deps, claim.accountId, claim.buyer);
}

async function inspectCredit(
  deps: CreditsReady,
  claim: FreeCreditClaimPayload,
) {
  const db = deps.database;
  const [stored] = await db
    .select({ grant: creditGrants })
    .from(creditClaims)
    .innerJoin(creditGrants, eq(creditClaims.grantId, creditGrants.id))
    .where(eq(creditClaims.githubUserId, claim.accountId))
    .limit(1);
  if (!stored) {
    const [total] = await db
      .select({ count: sql<number>`count(*)` })
      .from(creditClaims);
    if (!total || total.count >= deps.config.claimCap)
      refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.CAMPAIGN_FULL);
    return {
      status: CLAIM_STATUS.ELIGIBLE,
      valueUsdMicros: deps.config.grantValueUsdMicros,
      grantTtlDays: deps.config.grantTtlDays,
    };
  }
  const data = stored.grant;
  if (data.buyer !== claim.buyer)
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
  if (data.expiresAt <= deps.now())
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.EXPIRED);
  const grant = await signFreeCreditGrant(
    {
      version: FREE_CREDIT.version,
      grantId: data.id,
      buyer: data.buyer,
      issuedAt: data.createdAt,
      valueUsdMicros: data.budgetUsdMicros,
    },
    deps.signer,
    deps.config.grantPublicKey,
  );
  return {
    status: CLAIM_STATUS.GRANTED,
    expiresAt: data.expiresAt,
    grant,
    valueUsdMicros: data.remainingUsdMicros,
  };
}

async function hasClaim(db: CreditsDatabase, githubUserId: number) {
  const rows = await db
    .select({ id: creditClaims.githubUserId })
    .from(creditClaims)
    .where(eq(creditClaims.githubUserId, githubUserId))
    .limit(1);
  return rows.length > 0;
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
    valueUsdMicros: deps.config.grantValueUsdMicros,
    issuedAt,
  };
}

async function storeGrant(
  db: CreditsDatabase,
  githubUserId: number,
  payload: FreeCreditGrantPayload,
  cap: number,
  expiresAt: number,
) {
  const { grantId, buyer, valueUsdMicros, issuedAt } = payload;
  const [, claimed] = await db.batch([
    db.insert(creditGrants).values({
      id: grantId,
      expiresAt,
      buyer,
      budgetUsdMicros: valueUsdMicros,
      remainingUsdMicros: valueUsdMicros,
      createdAt: issuedAt,
    }),
    db
      .insert(creditClaims)
      .select(
        db
          .select({
            githubUserId: sql<number>`${githubUserId}`.as('github_user_id'),
            grantId: creditGrants.id,
            claimedDay: sql<string>`${utcDay(issuedAt)}`.as('claimed_day'),
            createdAt: creditGrants.createdAt,
          })
          .from(creditGrants)
          .where(
            and(
              eq(creditGrants.id, grantId),
              sql`(SELECT count(*) FROM ${creditClaims}) < ${cap}`,
            ),
          ),
      )
      .onConflictDoNothing()
      .returning({ id: creditClaims.githubUserId }),
    db
      .delete(creditGrants)
      .where(
        and(
          eq(creditGrants.id, grantId),
          sql`NOT EXISTS (SELECT 1 FROM ${creditClaims} WHERE ${creditClaims.grantId} = ${grantId})`,
        ),
      ),
  ]);
  return claimed.length === 1;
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

async function grantFor(deps: CreditsReady, accountId: number, buyer: string) {
  const db = deps.database;
  if (await hasClaim(db, accountId))
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
  const payload = grantPayload(deps, buyer);
  const grant = await signFreeCreditGrant(
    payload,
    deps.signer,
    deps.config.grantPublicKey,
  );
  const expiresAt =
    payload.issuedAt + deps.config.grantTtlDays * CREDIT_LIMITS.dayMs;
  const stored = await storeGrant(
    db,
    accountId,
    payload,
    deps.config.claimCap,
    expiresAt,
  ).catch(async (error: unknown) => {
    if (await claimHolds(db, accountId, payload.grantId)) return true;
    throw error;
  });
  if (!stored) {
    if (await hasClaim(db, accountId))
      refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.ALREADY_CLAIMED);
    refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.CAMPAIGN_FULL);
  }
  return {
    status: CLAIM_STATUS.GRANTED,
    expiresAt,
    grant,
    valueUsdMicros: payload.valueUsdMicros,
  };
}
