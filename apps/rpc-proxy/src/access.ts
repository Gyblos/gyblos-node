import {
  verifyBuyerRpcAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';

const BEARER = /^Bearer ([A-Za-z0-9_.-]+)$/u;

export interface Buyer {
  buyerNodeId: string;
  accountId: string;
}

export function bearerToken(header: string | undefined): string | undefined {
  return BEARER.exec(header ?? '')?.[1];
}

export async function authorize(
  token: string,
  keys: readonly BuyerAuthKey[],
  nowMs: number,
): Promise<Buyer | undefined> {
  const verified = await verifyBuyerRpcAccess(token, keys, nowMs);
  return verified === undefined
    ? undefined
    : { buyerNodeId: verified.buyerNodeId, accountId: verified.accountId };
}
