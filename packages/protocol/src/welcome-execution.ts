import { FREE_EXECUTION_CODES } from './constants';
import type { SignedOfferV2 } from './control-types';
import {
  parseFreeCreditToken,
  parseFreeCreditUsePayload,
  verifyFreeCreditMessage,
} from './free-credit';
import { freeExecutionFail as fail } from './free-execution-validation';
import { cachedInputRateV2, cacheUsageEnabled } from './pricing-v2';
import { publicAddressFromHex, publicObject } from './public-validation';

const BASE64_SIGNATURE_LENGTH = 88;
export interface WelcomeAuthorization {
  grant: string;
  useSignature: string;
}

export function welcomeUse({ offer }: SignedOfferV2, grant: string) {
  const { payload } = parseFreeCreditToken(grant);
  if (payload.buyer !== publicAddressFromHex(offer.buyerNodeId))
    return fail(FREE_EXECUTION_CODES.PEER);
  const cached = cacheUsageEnabled(offer);
  if (!cached && offer.prices.cachedInputAtomicPerMtok !== undefined)
    return fail(FREE_EXECUTION_CODES.BINDING);
  return parseFreeCreditUsePayload({
    grantId: payload.grantId,
    useId: offer.requestId,
    seller: publicAddressFromHex(offer.nodeId),
    modelId: offer.selection.modelId,
    inputUsdMicrosPerMillion: Number(offer.prices.inputAtomicPerMtok),
    ...(cached && {
      cachedInputUsdMicrosPerMillion: Number(cachedInputRateV2(offer.prices)),
    }),
    outputUsdMicrosPerMillion: Number(offer.prices.outputAtomicPerMtok),
    maxUsdMicros: Number(offer.maxAtomic),
  });
}
export function parseWelcomeAuthorization(
  value: unknown,
  quote: SignedOfferV2,
) {
  const { grant, useSignature } = publicObject(value, [
    'grant',
    'useSignature',
  ]);
  if (
    typeof grant !== 'string' ||
    typeof useSignature !== 'string' ||
    useSignature.length !== BASE64_SIGNATURE_LENGTH
  )
    return fail();
  welcomeUse(quote, grant);
  return { grant, useSignature };
}
export async function verifyWelcome(
  quote: SignedOfferV2,
  credit: WelcomeAuthorization,
) {
  if (
    !(await verifyFreeCreditMessage(
      'use',
      welcomeUse(quote, credit.grant),
      publicAddressFromHex(quote.offer.buyerNodeId),
      credit.useSignature,
    ))
  )
    return fail(FREE_EXECUTION_CODES.BINDING);
}
