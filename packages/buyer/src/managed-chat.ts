import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { controlAtomic, controlHex } from '@gyblos/protocol/control-validation';

import { replyError } from './chat-errors';
import { BUYER_MODELS, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat';
import { MANAGED_CHAT as fields } from './managed-constants';
import type { ManagedLimit } from './managed-permission';
import { hasEmptyBody, matchesPolicy } from './policy-request';

export interface ManagedAccess {
  policy?: BuyerApiPolicy;
  pinnedNodeId?: string;
  delegated: boolean;
}
function readLimit(
  request: IncomingMessage,
  { policy, pinnedNodeId, delegated }: ManagedAccess,
): ManagedLimit | undefined {
  const { headers } = request;
  const requestId = headers[fields.requestId];
  const model = headers[fields.model];
  if (
    !delegated ||
    !policy?.depositAtomic ||
    policy.maxAtomic === '0' ||
    policy.network !== MAINNET ||
    policy.mint !== MAINNET_USDC ||
    !pinnedNodeId ||
    headers.origin !== undefined ||
    typeof requestId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(requestId) ||
    typeof model !== 'string' ||
    model.length > BUYER_MODELS.nameCharacters ||
    !BUYER_MODELS.namePattern.test(model)
  )
    return;
  try {
    const seller = controlHex(headers[fields.seller]);
    const maximum = controlAtomic(headers[fields.maximum]);
    const prices = {
      inputAtomicPerMtok: controlAtomic(headers[fields.input]),
      outputAtomicPerMtok: controlAtomic(headers[fields.output]),
    };
    if (
      seller !== pinnedNodeId ||
      maximum === '0' ||
      (prices.inputAtomicPerMtok === '0' && prices.outputAtomicPerMtok === '0')
    )
      return;
    return {
      requestId,
      seller,
      model,
      prices,
      maximum:
        BigInt(maximum) < BigInt(policy.maxAtomic) ? maximum : policy.maxAtomic,
    };
  } catch {
    return;
  }
}
export function managedAdmission(
  request: IncomingMessage,
  response: ServerResponse,
  access: ManagedAccess,
) {
  if (request.url !== fields.path) return;
  const limit = readLimit(request, access);
  const { policy } = access;
  if (limit && policy) {
    response.setHeader('cache-control', 'no-store');
    response.setHeader(fields.requestId, limit.requestId);
    response.setHeader(fields.seller, limit.seller);
    if (request.method === 'GET' && hasEmptyBody(request)) {
      response
        .writeHead(HTTP_STATUS.noContent, { etag: '"' + policy.policyId + '"' })
        .end();
      return false;
    }
    if (request.method === 'POST' && matchesPolicy(request, policy))
      return limit;
  }
  replyError(response, new FreeBuyerError(FREE_BUYER_CODES.INVALID));
  return false;
}
