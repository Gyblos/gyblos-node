// The seller's public listing: what the daemon serves and its paid or free terms. No config loading here,
// so control startup and the lab host stay independent of config.toml reading.
import { PROTOCOL_FEE } from '@gyblos/config';
import {
  CACHE_USAGE_OPTION,
  MODEL_CLASSIFICATIONS,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
  REQUEST_OPTIONS,
  type ReasoningLevel,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type {
  InferenceOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { pinnedTokenizer, usesPinnedTokenizer } from '@gyblos/protocol/models';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import type { OfferModel } from './node-config';
import type { OfferPolicy } from './node-config-offer-policy';

// Token caps from config.toml `free = {...}`; the free execution handler enforces them.
export interface FreeOfferCaps {
  // Total tokens this offer gives away per day, across all buyers.
  dailyTokenCap: number;
  // Tokens per buyer NodeId per day; best effort, since NodeIds are free to create.
  perBuyerCap: number;
  // The longest answer one request may ask for; the model's context bounds it too.
  maxOutputTokens: number;
  promoRequired?: boolean;
}

export type SellerCatalogOffer = OfferPolicy & {
  // The catalog model id the offer's engine plugin serves.
  modelId: string;
  reasoning: readonly ReasoningLevel[];
  options?: readonly RequestOption[];
  // A paid offer's prices are the seller's own; buyers pay them plus the protocol fee (listedPrices).
} & (
    | { kind: typeof OFFER_PRICING_KINDS.PAID; prices: TokenPricesV2 }
    | { kind: typeof OFFER_PRICING_KINDS.FREE; caps: FreeOfferCaps }
  );

// The pinned Qwen3 0.6B with one reasoning level on the seller's Ollama; its public tokenizer is what
// makes an offer recountable, which paid offers require.
export const SERVED_OFFER = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  reasoning: [REASONING_LEVELS.OFF] satisfies readonly ReasoningLevel[],
} as const;

export function recountsWithPinnedTokenizer(model: OfferModel) {
  return (
    model.kind === MODEL_CLASSIFICATIONS.CATALOG &&
    usesPinnedTokenizer(model.id)
  );
}

export function meteringModelIds(offers: readonly SellerCatalogOffer[]) {
  const profiles = new Map<string, string>();
  for (const offer of offers) {
    const modelId = offer.modelId;
    const profile = pinnedTokenizer(modelId)?.meteringProfile ?? modelId;
    if (!profiles.has(profile)) profiles.set(profile, modelId);
  }
  return [...profiles.values()];
}

export const servedOptions = ({
  options = [],
}: SellerCatalogOffer): RequestOption[] => [
  ...new Set([...options, REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]),
];

export const servesOptions = (
  offer: SellerCatalogOffer,
  signed: InferenceOfferV2,
) =>
  signed.options?.every(
    (name) =>
      name === CACHE_USAGE_OPTION ||
      name === SESSION_BLOCKS.windowOption ||
      servedOptions(offer).some((option) => option === name),
  ) ?? true;

export type FreeSellerOffer = Extract<
  SellerCatalogOffer,
  { kind: typeof OFFER_PRICING_KINDS.FREE }
>;
// What buyers see and pay: zero on both sides for a free listing; for a paid one, the seller's price
// plus the protocol fee, rounded up, which quotes, ceilings and charges all use.
export function listedPrices(
  offer: SellerCatalogOffer,
  protocolFeeBps: number = PROTOCOL_FEE.bps,
): TokenPricesV2 {
  if (offer.kind === OFFER_PRICING_KINDS.FREE)
    return { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  return {
    inputAtomicPerMtok: grossAtomicPerMtok(
      offer.prices.inputAtomicPerMtok,
      protocolFeeBps,
    ),
    ...(offer.prices.cachedInputAtomicPerMtok !== undefined && {
      cachedInputAtomicPerMtok: grossAtomicPerMtok(
        offer.prices.cachedInputAtomicPerMtok,
        protocolFeeBps,
      ),
    }),
    outputAtomicPerMtok: grossAtomicPerMtok(
      offer.prices.outputAtomicPerMtok,
      protocolFeeBps,
    ),
  };
}
