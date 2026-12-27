import { createHash } from 'node:crypto';

import { canonicalJson } from '@gyblos/protocol';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  merchantLineBytes,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { ERRORS, LIMITS, PROVIDERS, STATUS } from '../constants';
import { selectModel } from '../contract';
import { fitsMerchantInput, managedChat } from '../managed-chat';
import { channelCost, grossPrices, ratesFor } from '../managed-pricing';
import { uuid } from '../wire';
import { MERCHANT_BATCH } from './batch-constants';
import type { MerchantJournal } from './journal';

export function merchantOffer(value: unknown) {
  const row = controlObject(value, [
    'model',
    'maxInputTokens',
    'maxOutputTokens',
    'inputAtomicPerMtok',
    'outputAtomicPerMtok',
    'capacity',
    'maxBatchAtomic',
  ]);
  const { model } = row;
  if (
    typeof model !== 'string' ||
    selectModel(model).provider !== PROVIDERS.GYBLOS
  )
    throw Error(ERRORS.CONFIG);
  const offer = {
    model,
    maxInputTokens: controlInteger(
      row.maxInputTokens,
      1,
      PUBLIC_RECORD_LIMITS.maxContextTokens,
    ),
    maxOutputTokens: controlInteger(row.maxOutputTokens, 1, LIMITS.tokens),
    inputAtomicPerMtok: controlAtomic(row.inputAtomicPerMtok),
    outputAtomicPerMtok: controlAtomic(row.outputAtomicPerMtok),
    capacity: controlInteger(row.capacity, 1, MERCHANT_BATCH.maxLines),
    maxBatchAtomic: controlAtomic(row.maxBatchAtomic),
  };
  if (offer.maxBatchAtomic === '0' || ratesFor(offer).maxChargeMicros < 1)
    throw Error(ERRORS.CONFIG);
  grossPrices(offer);
  return Object.freeze(offer);
}
export type MerchantOffer = ReturnType<typeof merchantOffer>;
export interface Service {
  offer: MerchantOffer;
  journal: MerchantJournal;
  runtime: { terms: PaymentSessionTerms };
}
export function merchantPurchase({ offer, runtime }: Service, value: unknown) {
  const row = controlObject(value, [
    'seller',
    'requestId',
    'chat',
    'prices',
    'maxAtomic',
  ]);
  const { requestId, seller } = row;
  if (!uuid(requestId) || seller !== runtime.terms.sellerNodeId)
    throw Error(ERRORS.BAD);
  const chat = managedChat(row.chat);
  if (!fitsMerchantInput(chat, offer.maxInputTokens))
    throw Error(ERRORS.TOO_LARGE);
  const output = controlInteger(
    chat.max_tokens ?? chat.max_completion_tokens,
    1,
    offer.maxOutputTokens,
  );
  const prices = grossPrices(offer);
  const maxAtomic = String(
    channelCost(offer, { input: offer.maxInputTokens, output }),
  );
  if (
    chat.model !== offer.model ||
    canonicalJson(prices) !== canonicalJson(row.prices) ||
    row.maxAtomic !== maxAtomic ||
    maxAtomic === '0' ||
    BigInt(maxAtomic) > BigInt(offer.maxBatchAtomic) ||
    BigInt(maxAtomic) > BigInt(runtime.terms.depositAtomic)
  )
    throw Error(ERRORS.BAD);
  const purchase = { requestId, seller, prices, chat, maxAtomic };
  if (Buffer.byteLength(JSON.stringify(chat)) > LIMITS.body)
    throw Error(ERRORS.TOO_LARGE);
  const requestDigest = createHash('sha256')
    .update(merchantLineBytes(offer, purchase))
    .digest('hex');
  return { purchase, line: { requestId, requestDigest, maxAtomic } };
}
export type Purchase = ReturnType<typeof merchantPurchase>['purchase'];

export function refusal(
  status: number = STATUS.PROVIDER,
  unsent = false,
  lineId?: string,
) {
  return Response.json(
    {
      ...(lineId && { lineId }),
      error: {
        code: unsent ? ERRORS.UNAVAILABLE : ERRORS.REVIEW,
        ...(unsent && { [BUYER_API.NEVER_SENT_FIELD]: true }),
      },
    },
    {
      status,
      headers: { 'x-should-retry': 'false', 'cache-control': 'no-store' },
    },
  );
}
