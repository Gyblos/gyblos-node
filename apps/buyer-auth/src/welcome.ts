import {
  BUYER_AUTH_LIMITS as LIMIT,
  BUYER_AUTH_ROUTES as ROUTE,
} from '@gyblos/protocol/buyer-auth';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  CLAIM_ERRORS as ERROR,
  signFreeCreditClaim,
  CLAIM_STATUS as STATUS,
  WELCOME_OFFER_DIGEST,
} from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';
import { hasMethod } from '@gyblos/worker/bindings';

import { AUTH_CAUSE, AUTH_PHASE } from './constants';
import {
  AuthRefusal,
  readJson,
  statusCause,
  transportCause,
  unauthorized,
  unavailable,
} from './http';
import { admit, proveNode, type NodeProof } from './proof';
import { sessions } from './schema';
import { active, d1, type Dependencies } from './sessions';

function isService(
  value: unknown,
): value is { fetch(request: Request): Promise<Response> } {
  return hasMethod(value, 'fetch');
}
const TIMEOUT_MS = 5000;
export async function welcome(
  deps: Dependencies,
  route: typeof ROUTE.CREDIT_STATUS | typeof ROUTE.CREDIT_CLAIM,
  proof: NodeProof,
  service: unknown,
) {
  if (!isService(service))
    return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
  const [session] = await d1(
    deps.db
      .select()
      .from(sessions)
      .where(await active(proof.token, deps.now())),
  );
  if (!session) return unauthorized();
  await proveNode(deps.nodeLimiter, route, session.node, proof);
  await admit(deps.accountLimiter, session.account);
  const createdAt = session.accountCreatedAt;
  const issuedAt = deps.now();
  if (
    session.expiry <= issuedAt ||
    createdAt === null ||
    createdAt < 0 ||
    createdAt > issuedAt
  )
    return unauthorized();
  const claimToken = await signFreeCreditClaim(
    {
      claim: route === ROUTE.CREDIT_CLAIM,
      offerDigest: WELCOME_OFFER_DIGEST,
      buyer: publicAddressFromHex(session.node),
      accountId: Number(session.account),
      createdAt,
      issuedAt,
    },
    deps.signer,
  );
  try {
    const response = await service.fetch(
      new Request(new URL(FREE_CREDIT.claimPath, 'https://credits.internal'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ claimToken }),
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    return await creditResponse(response, route, deps.now());
  } catch (error) {
    if (error instanceof AuthRefusal) throw error;
    return unavailable(AUTH_PHASE.CREDITS, transportCause(error));
  }
}
async function creditResponse(
  response: Response,
  route: typeof ROUTE.CREDIT_STATUS | typeof ROUTE.CREDIT_CLAIM,
  now: number,
) {
  const invalidBody = () =>
    unavailable(
      AUTH_PHASE.CREDITS,
      response.ok ? AUTH_CAUSE.BODY : statusCause(response.status),
    );
  const result = await readJson(response, LIMIT.maxBodyBytes, invalidBody);
  if (!result || typeof result !== 'object') return invalidBody();
  if (!response.ok && 'error' in result) {
    switch (result.error) {
      case ERROR.ACCOUNT_TOO_NEW:
        return { status: STATUS.YOUNG };
      case ERROR.CAMPAIGN_FULL:
        return { status: STATUS.FULL };
      case ERROR.EXPIRED:
        return { status: STATUS.EXPIRED };
      case ERROR.ALREADY_CLAIMED:
        return { status: STATUS.OTHER };
    }
  }
  if (!response.ok || !('status' in result) || !('valueUsdMicros' in result))
    return invalidBody();
  const { status, valueUsdMicros } = result;
  if (
    typeof valueUsdMicros !== 'number' ||
    !Number.isSafeInteger(valueUsdMicros) ||
    valueUsdMicros < 0
  )
    return invalidBody();
  if (
    status === STATUS.ELIGIBLE &&
    route === ROUTE.CREDIT_STATUS &&
    'grantTtlDays' in result &&
    typeof result.grantTtlDays === 'number' &&
    Number.isSafeInteger(result.grantTtlDays) &&
    result.grantTtlDays > 0
  )
    return { status, valueUsdMicros, grantTtlDays: result.grantTtlDays };
  if (
    status === STATUS.GRANTED &&
    'grant' in result &&
    typeof result.grant === 'string' &&
    'expiresAt' in result &&
    typeof result.expiresAt === 'number' &&
    Number.isSafeInteger(result.expiresAt) &&
    result.expiresAt > now
  )
    return {
      status,
      valueUsdMicros,
      grant: result.grant,
      expiresAt: result.expiresAt,
    };
  return invalidBody();
}
