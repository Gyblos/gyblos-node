import { ed25519 } from '@noble/curves/ed25519';

import {
  buyerProofBytes,
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  type BuyerProofRoute,
} from '@gyblos/protocol/buyer-auth';
import { publicHex, publicObject } from '@gyblos/protocol/public-validation';
import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

import { AUTH_FLOW, AUTH_HTTP } from './constants';
import { AuthRefusal, invalid, unauthorized } from './http';

export function readProof(
  body: unknown,
  field: 'deviceToken' | 'refreshToken',
) {
  try {
    const row = publicObject(body, [field, 'nodeProof']);
    return {
      token: publicHex(row[field], AUTH_FLOW.tokenBytes),
      signature: publicHex(row.nodeProof, LIMIT.signatureBytes),
    };
  } catch {
    return invalid();
  }
}
export type NodeProof = ReturnType<typeof readProof>;

export async function admit(limiter: RateLimiter, key: string) {
  if (!(await allowed(limiter, key)))
    throw new AuthRefusal(ERROR.RATE_LIMITED, AUTH_HTTP.RATE_LIMITED);
}
export async function proveNode(
  limiter: RateLimiter,
  route: BuyerProofRoute,
  node: string,
  proof: NodeProof,
) {
  try {
    const point = ed25519.Point.fromHex(node, false);
    if (
      point.isSmallOrder() ||
      !point.isTorsionFree() ||
      !ed25519.verify(
        proof.signature,
        buyerProofBytes(route, node, proof.token),
        node,
        { zip215: false },
      )
    )
      return unauthorized();
  } catch {
    return unauthorized();
  }
  await admit(limiter, node);
}
