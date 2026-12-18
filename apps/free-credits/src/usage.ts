import { and, eq, gt, gte, sql } from 'drizzle-orm';

import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  FreeCreditError,
  parseFreeCreditReportPayload,
  parseFreeCreditUsePayload,
  verifyFreeCreditGrant,
  verifyFreeCreditMessage,
  type FreeCreditUsePayload,
} from '@gyblos/protocol/free-credit';
import { publicObject } from '@gyblos/protocol/public-validation';
import { allowed } from '@gyblos/worker/rate-limit';

import {
  CREDIT_CODES,
  CREDIT_LIMITS,
  CREDIT_RESERVATION_STATES,
  CREDIT_STATUS,
} from './constants';
import type { CreditsDatabase } from './d1-client';
import type { CreditsReady } from './deps';
import { invalidRequestOnFailure, refuse } from './http';
import { creditGrants, creditReservations } from './schema';

function boundedText(value: unknown, maxCharacters: number): string {
  if (typeof value !== 'string' || value === '' || value.length > maxCharacters)
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  return value;
}

function parseReserveBody(body: unknown) {
  const row = invalidRequestOnFailure(() =>
    publicObject(body, ['grant', 'use', 'useSignature', 'sellerSignature']),
  );
  return {
    grant: boundedText(row.grant, FREE_CREDIT.maxTokenCharacters),
    use: invalidRequestOnFailure(() => parseFreeCreditUsePayload(row.use)),
    useSignature: boundedText(
      row.useSignature,
      CREDIT_LIMITS.maxSignatureCharacters,
    ),
    sellerSignature: boundedText(
      row.sellerSignature,
      CREDIT_LIMITS.maxSignatureCharacters,
    ),
  };
}

function parseReportBody(body: unknown) {
  const row = invalidRequestOnFailure(() =>
    publicObject(body, ['useId', 'seller', 'actualTokens', 'sellerSignature']),
  );
  const report = invalidRequestOnFailure(() =>
    parseFreeCreditReportPayload({
      useId: row.useId,
      seller: row.seller,
      actualTokens: row.actualTokens,
    }),
  );
  return {
    ...report,
    sellerSignature: boundedText(
      row.sellerSignature,
      CREDIT_LIMITS.maxSignatureCharacters,
    ),
  };
}

function requireDesignated(deps: CreditsReady, seller: string): void {
  if (!deps.config.designatedSellers.includes(seller))
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.SELLER_NOT_DESIGNATED);
}

async function verifiedGrant(deps: CreditsReady, grant: string) {
  try {
    return await verifyFreeCreditGrant(grant, deps.config.grantPublicKey);
  } catch (error) {
    if (error instanceof FreeCreditError)
      refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.INVALID_GRANT);
    throw error;
  }
}

async function isRecorded(
  db: CreditsDatabase,
  useId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: creditReservations.id })
    .from(creditReservations)
    .where(eq(creditReservations.id, useId))
    .limit(1);
  return rows.length > 0;
}

async function refuseUnfunded(
  db: CreditsDatabase,
  grantId: string,
): Promise<void> {
  const known = await db
    .select({ id: creditGrants.id })
    .from(creditGrants)
    .where(eq(creditGrants.id, grantId))
    .limit(1);
  if (known.length === 0)
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.UNKNOWN_GRANT);
  refuse(CREDIT_STATUS.PAYMENT_REQUIRED, CREDIT_CODES.BUDGET_EXHAUSTED);
}

async function reserveAtomically(
  db: CreditsDatabase,
  use: FreeCreditUsePayload,
  now: number,
): Promise<void> {
  const funded = and(
    eq(creditGrants.id, use.grantId),
    gte(creditGrants.remainingTokens, use.tokens),
    gt(creditGrants.expiresAt, now),
  );
  const [recorded] = await db
    .batch([
      db
        .insert(creditReservations)
        .select(
          db
            .select({
              id: sql<string>`${use.useId}`.as('id'),
              grantId: creditGrants.id,
              seller: sql<string>`${use.seller}`.as('seller'),
              reservedTokens: sql<number>`${use.tokens}`.as('reserved_tokens'),
              actualTokens: sql<null>`null`.as('actual_tokens'),
              state: sql<string>`${CREDIT_RESERVATION_STATES.RESERVED}`.as(
                'state',
              ),
              createdAt: sql<number>`${now}`.as('created_at'),
              updatedAt: sql<number>`${now}`.as('updated_at'),
            })
            .from(creditGrants)
            .where(funded),
        )
        .returning({ id: creditReservations.id }),
      db
        .update(creditGrants)
        .set({
          remainingTokens: sql`${creditGrants.remainingTokens} - ${use.tokens}`,
        })
        .where(
          and(
            funded,
            sql`EXISTS (SELECT 1 FROM ${creditReservations} WHERE ${creditReservations.id} = ${use.useId})`,
          ),
        )
        .returning({ id: creditGrants.id }),
    ])
    .catch(async (error: unknown) => {
      if (await isRecorded(db, use.useId))
        refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.USE_ALREADY_RECORDED);
      throw error;
    });
  if (recorded.length === 0) {
    if (await isRecorded(db, use.useId))
      refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.USE_ALREADY_RECORDED);
    await refuseUnfunded(db, use.grantId);
  }
}

export async function reserve(deps: CreditsReady, body: unknown) {
  if (!deps.limiters.grant)
    refuse(CREDIT_STATUS.SERVICE_UNAVAILABLE, CREDIT_CODES.UNAVAILABLE);
  const { grant, use, useSignature, sellerSignature } = parseReserveBody(body);
  const payload = await verifiedGrant(deps, grant);
  if (payload.grantId !== use.grantId)
    refuse(CREDIT_STATUS.BAD_REQUEST, CREDIT_CODES.INVALID_REQUEST);
  const now = deps.now();
  if (now >= payload.expiresAt)
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.GRANT_EXPIRED);
  requireDesignated(deps, use.seller);
  if (!(await verifyFreeCreditMessage('use', use, payload.buyer, useSignature)))
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.BUYER_SIGNATURE_INVALID);
  if (
    !(await verifyFreeCreditMessage(
      'reserve',
      use,
      use.seller,
      sellerSignature,
    ))
  )
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.SELLER_SIGNATURE_INVALID);
  if (!(await allowed(deps.limiters.grant, use.grantId)))
    refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.RATE_LIMITED);
  if (await isRecorded(deps.database, use.useId))
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.USE_ALREADY_RECORDED);
  await reserveAtomically(deps.database, use, now);
  return { useId: use.useId, reservedTokens: use.tokens };
}

export async function report(deps: CreditsReady, body: unknown) {
  const { useId, seller, actualTokens, sellerSignature } =
    parseReportBody(body);
  const reportPayload = { useId, seller, actualTokens };
  if (
    !(await verifyFreeCreditMessage(
      'report',
      reportPayload,
      seller,
      sellerSignature,
    ))
  )
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.SELLER_SIGNATURE_INVALID);
  requireDesignated(deps, seller);
  const db = deps.database;
  const [reservation] = await db
    .select()
    .from(creditReservations)
    .where(eq(creditReservations.id, useId))
    .limit(1);
  if (!reservation) refuse(CREDIT_STATUS.NOT_FOUND, CREDIT_CODES.USE_NOT_FOUND);
  if (reservation.seller !== seller)
    refuse(CREDIT_STATUS.FORBIDDEN, CREDIT_CODES.SELLER_MISMATCH);
  if (reservation.state !== CREDIT_RESERVATION_STATES.RESERVED)
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.USE_ALREADY_REPORTED);
  if (actualTokens > reservation.reservedTokens)
    refuse(
      CREDIT_STATUS.UNPROCESSABLE_CONTENT,
      CREDIT_CODES.USAGE_EXCEEDS_RESERVATION,
    );
  const refund = reservation.reservedTokens - actualTokens;
  const [refunded, marked] = await db.batch([
    db
      .update(creditGrants)
      .set({
        remainingTokens: sql`${creditGrants.remainingTokens} + ${refund}`,
      })
      .where(
        and(
          eq(creditGrants.id, reservation.grantId),
          sql`EXISTS (SELECT 1 FROM ${creditReservations} WHERE ${creditReservations.id} = ${useId} AND ${creditReservations.state} = ${CREDIT_RESERVATION_STATES.RESERVED})`,
        ),
      )
      .returning({ id: creditGrants.id }),
    db
      .update(creditReservations)
      .set({
        state: CREDIT_RESERVATION_STATES.REPORTED,
        actualTokens,
        updatedAt: deps.now(),
      })
      .where(
        and(
          eq(creditReservations.id, useId),
          eq(creditReservations.state, CREDIT_RESERVATION_STATES.RESERVED),
        ),
      )
      .returning({ id: creditReservations.id }),
  ]);
  if (refunded.length !== 1 || marked.length !== 1)
    refuse(CREDIT_STATUS.CONFLICT, CREDIT_CODES.USE_ALREADY_REPORTED);
  return { useId, refundedTokens: refund };
}
