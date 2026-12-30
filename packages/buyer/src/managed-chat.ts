import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import type { BuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import { controlAtomic, controlHex } from '@gyblos/protocol/control-validation';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';

import { replyError, replyJson } from './chat-errors';
import { BUYER_MODELS, FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat';
import { chatUsage, paymentFields } from './free-sse';
import { MANAGED_CHAT as fields } from './managed-constants';
import { managedBinding, type ManagedLimit } from './managed-permission';
import { approvedPayment } from './paid-stop';
import { hasEmptyBody, matchesPolicy } from './policy-request';

export interface ManagedAccess {
  policy?: BuyerApiPolicy;
  keyId?: string;
  apiKeys?: BuyerApiKeys;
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
    const cachedInputAtomicPerMtok = headers[fields.cachedInput];
    const prices = parseTokenPricesV2({
      inputAtomicPerMtok: headers[fields.input],
      outputAtomicPerMtok: headers[fields.output],
      ...(cachedInputAtomicPerMtok !== undefined && {
        cachedInputAtomicPerMtok,
      }),
    });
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
      requestedMaximum: maximum,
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
    if (request.headers[fields.receipt] !== undefined) {
      if (
        request.method === 'GET' &&
        hasEmptyBody(request) &&
        request.headers[fields.receipt] === '1' &&
        access.keyId
      ) {
        const saved = access.apiKeys?.managedReceipt(
          access.keyId,
          limit.requestId,
        );
        if (!saved) {
          const release = access.apiKeys?.managedRelease(
            access.keyId,
            limit.requestId,
          );
          if (release?.bindingDigest === managedBinding(limit)) {
            response
              .writeHead(HTTP_STATUS.unprocessableContent, {
                'content-type': 'application/json',
              })
              .end(
                JSON.stringify({
                  lineId: limit.requestId,
                  seller: limit.seller,
                  model: limit.model,
                  prices: limit.prices,
                  maxAtomic: limit.requestedMaximum,
                  error: { [BUYER_API.UNCHARGED_FIELD]: true },
                }),
              );
            return false;
          }
          response.writeHead(HTTP_STATUS.serviceUnavailable).end();
          return false;
        }
        if (saved.bindingDigest === managedBinding(limit)) {
          replyJson(response, {
            lineId: limit.requestId,
            seller: limit.seller,
            model: limit.model,
            choices: [{ finish_reason: saved.finishReason }],
            usage: chatUsage(saved),
            [BUYER_API.EXECUTION_FIELD]: OFFER_PRICING_KINDS.PAID,
            ...paymentFields(approvedPayment(saved.maxAtomic, saved.session)),
          });
          return false;
        }
      }
    } else if (request.method === 'GET' && hasEmptyBody(request)) {
      response
        .writeHead(HTTP_STATUS.noContent, { etag: '"' + policy.policyId + '"' })
        .end();
      return false;
    } else if (request.method === 'POST' && matchesPolicy(request, policy))
      return limit;
  }
  replyError(response, new FreeBuyerError(FREE_BUYER_CODES.INVALID));
  return false;
}
