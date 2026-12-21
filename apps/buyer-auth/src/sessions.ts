import { and, eq, gt, inArray, lte, sql, type SQL } from 'drizzle-orm';

import {
  BUYER_AUTH_ERRORS as ERROR,
  issueBuyerAccess,
  issueBuyerRpcAccess,
  BUYER_AUTH_LIMITS as LIMIT,
  BUYER_AUTH_ROUTES as ROUTE,
  BUYER_AUTH_STATUS as STATUS,
  type BuyerRpcAccess,
  type BuyerSession,
  type BuyerSessionPending,
} from '@gyblos/protocol/buyer-auth';
import type { Signer } from '@gyblos/protocol/signing';
import { createD1Orm, type D1Database } from '@gyblos/worker/d1';
import type { RateLimiter } from '@gyblos/worker/rate-limit';

import {
  AUTH_CAUSE,
  AUTH_DIAGNOSTIC,
  AUTH_FLOW,
  AUTH_PHASE,
  GITHUB_THROTTLE_CAUSES,
} from './constants';
import { begin, poll, type GithubDevice } from './github';
import { AuthRefusal, expired, unauthorized, unavailable } from './http';
import { admit, proveNode, type NodeProof } from './proof';
import * as schema from './schema';
import { challenges, sessions } from './schema';
import { digest, openCode, randomToken, seal } from './tokens';

export function authDb(database: D1Database) {
  return createD1Orm(database, schema, 'buyer auth');
}
export function d1<T>(query: PromiseLike<T>) {
  return Promise.resolve(query).catch(() => unavailable(AUTH_PHASE.D1));
}
export interface Dependencies extends GithubDevice {
  db: ReturnType<typeof authDb>;
  nodeLimiter: RateLimiter;
  accountLimiter: RateLimiter;
  kid: string;
  signer: Signer;
  now: () => number;
}

export async function start(deps: Dependencies, node: string) {
  const deviceToken = randomToken();
  const now = deps.now();
  const { device, code } = await begin(deps, deviceToken);
  await d1(
    deps.db.insert(challenges).values({
      digest: await digest(deviceToken),
      node,
      code: await seal(deviceToken, code),
      interval: device.interval,
      next: now + device.interval * LIMIT.msPerSecond,
      expiry: now + device.expiresIn * LIMIT.msPerSecond,
    }),
  );
  return device;
}

function pending(interval: number): BuyerSessionPending {
  return { status: STATUS.PENDING, interval };
}
async function claimPoll(
  deps: Dependencies,
  hash: string,
  node: string,
  now: number,
) {
  const match = and(eq(challenges.digest, hash), eq(challenges.node, node));
  const [row] = await d1(
    deps.db
      .update(challenges)
      .set({
        next: sql`${now} + max(${challenges.interval} * ${LIMIT.msPerSecond}, ${AUTH_FLOW.pollLeaseMs})`,
      })
      .where(and(match, gt(challenges.expiry, now), lte(challenges.next, now)))
      .returning(),
  );
  if (row) return row;
  const [current] = await d1(deps.db.select().from(challenges).where(match));
  if (!current) return unauthorized();
  if (current.expiry <= now) return expired();
  return pending(
    Math.max(1, Math.ceil((current.next - now) / LIMIT.msPerSecond)),
  );
}
function closesChallenge(error: unknown) {
  return (
    error instanceof AuthRefusal &&
    (error.code === ERROR.DENIED ||
      error.code === ERROR.EXPIRED ||
      error.phase === AUTH_PHASE.GITHUB_PROFILE)
  );
}
type PollWindow = { interval: number; expiry: number };
function throttleOf(error: unknown) {
  if (!(error instanceof AuthRefusal)) return undefined;
  const { cause, code, phase } = error;
  return phase === AUTH_PHASE.GITHUB_POLL &&
    code === ERROR.UNAVAILABLE &&
    GITHUB_THROTTLE_CAUSES.some((known) => known === cause)
    ? error
    : undefined;
}
function challengeScope(...conditions: (SQL | undefined)[]): SQL {
  const scope = and(...conditions);
  if (!scope) throw new Error('Challenge scope is empty.');
  return scope;
}
async function deferPoll(
  deps: Dependencies,
  match: SQL,
  window: PollWindow,
  throttle: AuthRefusal,
): Promise<BuyerSessionPending> {
  const now = deps.now();
  const requested = throttle.retryAfter ?? AUTH_FLOW.throttleSeconds;
  const remaining = Math.max(
    1,
    Math.floor((window.expiry - now) / LIMIT.msPerSecond),
  );
  const wait = Math.min(
    Math.max(requested, window.interval),
    LIMIT.maxInterval,
  );
  const delay = Math.min(wait, remaining);
  console.warn(AUTH_DIAGNOSTIC.THROTTLED, throttle.phase, throttle.cause);
  await d1(
    deps.db
      .update(challenges)
      .set({
        next: Math.min(now + wait * LIMIT.msPerSecond, window.expiry),
      })
      .where(match),
  );
  return pending(delay);
}
async function pollGithub(
  deps: Dependencies,
  match: SQL,
  window: PollWindow,
  code: string,
) {
  try {
    return await poll(deps, code, window.interval);
  } catch (error) {
    const throttle = throttleOf(error);
    if (throttle) return deferPoll(deps, match, window, throttle);
    if (closesChallenge(error))
      await deps.db
        .delete(challenges)
        .where(match)
        .catch(() =>
          console.warn(
            AUTH_DIAGNOSTIC.CLEANUP,
            AUTH_PHASE.D1,
            AUTH_CAUSE.ERROR,
          ),
        );
    throw error;
  }
}
export async function complete(
  deps: Dependencies,
  proof: NodeProof,
): Promise<BuyerSession | BuyerSessionPending> {
  const deviceToken = proof.token;
  const hash = await digest(deviceToken);
  const [stored] = await d1(
    deps.db
      .select({ node: challenges.node })
      .from(challenges)
      .where(eq(challenges.digest, hash)),
  );
  if (!stored) return unauthorized();
  await proveNode(deps.nodeLimiter, ROUTE.COMPLETE, stored.node, proof);
  const challenge = await claimPoll(deps, hash, stored.node, deps.now());
  if ('status' in challenge) return challenge;
  const match = challengeScope(
    eq(challenges.digest, hash),
    eq(challenges.next, challenge.next),
  );
  const code = await openCode(deviceToken, challenge.code);
  const result = await pollGithub(deps, match, challenge, code);
  if ('status' in result) return result;
  const now = deps.now();
  if (now >= challenge.expiry) return expired();
  if (result.interval !== undefined) {
    await d1(
      deps.db
        .update(challenges)
        .set({
          interval: result.interval,
          next: now + result.interval * LIMIT.msPerSecond,
        })
        .where(match),
    );
    return pending(result.interval);
  }
  const removed = await d1(
    deps.db
      .delete(challenges)
      .where(match)
      .returning({ digest: challenges.digest }),
  );
  if (!removed.length) return unauthorized();
  await admit(deps.accountLimiter, result.account);
  const refreshToken = randomToken();
  const expiry = now + LIMIT.refreshMs;
  const issued = await issueBuyerAccess(
    deps.kid,
    challenge.node,
    now,
    deps.signer,
  );
  await d1(
    deps.db.insert(sessions).values({
      digest: await digest(refreshToken),
      node: challenge.node,
      account: result.account,
      accountCreatedAt: Number.isSafeInteger(result.createdAt)
        ? result.createdAt
        : null,
      expiry,
    }),
  );
  return {
    status: STATUS.AUTHORIZED,
    accountId: result.account,
    ...issued,
    refreshToken,
    refreshExpiresAt: expiry,
  };
}

export async function active(refreshToken: string, now: number) {
  return and(
    eq(sessions.digest, await digest(refreshToken)),
    gt(sessions.expiry, now),
  );
}
export async function refresh(
  deps: Dependencies,
  proof: NodeProof,
): Promise<BuyerSession> {
  const previous = proof.token;
  const [stored] = await d1(
    deps.db
      .select({ node: sessions.node, account: sessions.account })
      .from(sessions)
      .where(await active(previous, deps.now())),
  );
  if (!stored) return unauthorized();
  await proveNode(deps.nodeLimiter, ROUTE.REFRESH, stored.node, proof);
  await admit(deps.accountLimiter, stored.account);
  const now = deps.now();
  const refreshToken = randomToken();
  const refreshExpiresAt = now + LIMIT.refreshMs;
  const [session] = await d1(
    deps.db
      .update(sessions)
      .set({ digest: await digest(refreshToken), expiry: refreshExpiresAt })
      .where(
        and(
          await active(previous, now),
          eq(sessions.node, stored.node),
          eq(sessions.account, stored.account),
        ),
      )
      .returning(),
  );
  if (!session) return unauthorized();
  const issued = await issueBuyerAccess(
    deps.kid,
    session.node,
    now,
    deps.signer,
  );
  return {
    status: STATUS.AUTHORIZED,
    accountId: session.account,
    ...issued,
    refreshToken,
    refreshExpiresAt,
  };
}

export async function rpc(
  deps: Dependencies,
  proof: NodeProof,
): Promise<BuyerRpcAccess> {
  const [stored] = await d1(
    deps.db
      .select({ node: sessions.node, account: sessions.account })
      .from(sessions)
      .where(await active(proof.token, deps.now())),
  );
  if (!stored) return unauthorized();
  await proveNode(deps.nodeLimiter, ROUTE.RPC, stored.node, proof);
  await admit(deps.accountLimiter, stored.account);
  return issueBuyerRpcAccess(
    deps.kid,
    stored.node,
    stored.account,
    deps.now(),
    deps.signer,
  );
}

export async function logout(
  deps: Pick<Dependencies, 'db' | 'now'>,
  refreshToken: string,
  all: boolean,
) {
  const match = await active(refreshToken, deps.now());
  const scope = all
    ? inArray(
        sessions.account,
        deps.db
          .select({ account: sessions.account })
          .from(sessions)
          .where(match),
      )
    : match;
  const removed = await d1(
    deps.db
      .delete(sessions)
      .where(scope)
      .returning({ account: sessions.account }),
  );
  if (!removed.length) return unauthorized();
  return { revoked: true };
}
export async function removeExpired(database: D1Database, now: number) {
  const db = authDb(database);
  await db.batch([
    db.delete(challenges).where(lte(challenges.expiry, now)),
    db.delete(sessions).where(lte(sessions.expiry, now)),
  ]);
}
