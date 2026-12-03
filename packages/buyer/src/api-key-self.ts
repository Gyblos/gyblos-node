import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import type { BuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  BUYER_KEY_CODES,
  type BuyerApiKeySummary,
  type BuyerKeyCode,
} from '@gyblos/protocol/buyer-api-keys';
import {
  BUYER_KEY_SELF,
  parseBuyerKeySelfRead,
  type BuyerKeySelfRead,
} from '@gyblos/protocol/buyer-key-self';

import { FREE_BUYER } from './constants';

type SelfSummary = BuyerApiKeySummary & { expiresAt?: number };
function reply(response: ServerResponse, status: number, data: unknown) {
  response
    .writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      [FREE_BUYER.noRetryHeader]: 'false',
    })
    .end(JSON.stringify(data));
}
function refusal(response: ServerResponse, status: number, code: BuyerKeyCode) {
  reply(response, status, { error: { code } });
}
export async function handleBuyerKeySelf(
  request: IncomingMessage,
  response: ServerResponse,
  keys: BuyerApiKeys | undefined,
  keyId: string | undefined,
) {
  if (request.url?.split('?')[0] !== BUYER_KEY_SELF.PATH) return false;
  response.shouldKeepAlive = false;
  if (!keys || !keyId) {
    refusal(response, HTTP_STATUS.forbidden, BUYER_KEY_CODES.UNAUTHORIZED);
    return true;
  }
  if (request.method !== 'GET' || request.headers.origin !== undefined) {
    refusal(response, HTTP_STATUS.badRequest, BUYER_KEY_CODES.INVALID);
    return true;
  }
  const snapshot = await keys.snapshot();
  const key: SelfSummary | undefined = snapshot.keys.find(
    (candidate) => candidate.id === keyId,
  );
  if (!key || key.revoked) {
    refusal(response, HTTP_STATUS.forbidden, BUYER_KEY_CODES.UNAUTHORIZED);
    return true;
  }
  const remaining = (
    BigInt(key.limitAtomic) -
    BigInt(key.spentAtomic) -
    BigInt(key.reservedAtomic)
  ).toString();
  const read: BuyerKeySelfRead = {
    name: key.name,
    limitAtomic: key.limitAtomic,
    spentAtomic: key.spentAtomic,
    reservedAtomic: key.reservedAtomic,
    remainingAtomic: remaining,
    network: snapshot.scope.network,
    mint: snapshot.scope.mint,
    paused: snapshot.blocked,
  };
  if (key.expiresAt !== undefined) read.expiresAt = key.expiresAt;
  reply(response, HTTP_STATUS.ok, parseBuyerKeySelfRead(read));
  return true;
}
