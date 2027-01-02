// Evaluates live quote policy over caller-owned snapshots; never generates inference, reserves slots or pays.
import { readsInTime } from '@gyblos/config';
import { canonicalJson } from '@gyblos/protocol';
import {
  CONTROL_AVAILABILITY,
  CONTROL_CODES,
  CONTROL_LIMITS,
  CONTROL_PAID_ALPN,
  CONTROL_RECORD_VERSION,
  PUBLIC_RECORD_KINDS,
  type ControlMeteringMode,
  type ReasoningLevel,
  type RequestOption,
} from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseOfferQuery,
} from '@gyblos/protocol/control-requests';
import type {
  InferenceOfferV2,
  ModelSelection,
  OfferQuery,
  PublicCatalogV2,
  PublicModelV2,
  SignedOfferV2,
  SignedPublicV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import {
  controlFail,
  controlInteger,
} from '@gyblos/protocol/control-validation';
import type {
  EngineCapabilities,
  EngineDescription,
} from '@gyblos/protocol/engine';
import {
  parseOfferV2,
  signOfferV2,
  verifyOfferV2,
} from '@gyblos/protocol/offer-v2';
import {
  baseProfileSelection,
  catalogDigestV2,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';
import type { Signer } from '@gyblos/protocol/signing';

import { agreedOptions } from './control-options';
import { withinPriceCeilingsV2 } from './pricing-v2';
import {
  discountPricesV2,
  promoDiscountBps,
  quotedPrices,
  redeemPromoCode,
  tokenPricesOf,
  verifyPromoDiscount,
  type PromoRedemptionLedger,
} from './promo-codes';

export interface QuoteModel {
  minimumPrices?: TokenPricesV2;
  selection: ModelSelection;
  model: EngineDescription;
  capabilities: EngineCapabilities;
  reasoning: readonly ReasoningLevel[];
  meteringMode: ControlMeteringMode;
  // The longest answer the offer serves per request; unset, the context alone bounds it.
  maxOutputTokens?: number;
  // Whether this offer can execute tool-aware requests.
  tools?: boolean;
  // How fast this offer's engine reads a prompt, in input tokens per second, as measured so far;
  // undefined until measured.
  readingTokensPerSecond?: () => number | undefined;
  promoRequired?: boolean;
  options?: readonly RequestOption[];
  cacheUsage?: boolean;
  cachedInputAtomicPerMtok?: string;
}
export interface QuoteReadiness {
  generation: number;
  busy: boolean;
  observedAt: number;
  validUntil: number;
}
export interface QuoteContext {
  blockWindow?: number;
  buyerAccessExpiry?: number;
  catalog: SignedPublicV2;
  owner: string;
  nodeId: string;
  remoteNodeId: string;
  payTo: string;
  feePayer: string;
  authorizer: string;
  endpoint: InferenceOfferV2['endpoint'];
  relayOnly: boolean;
  models: readonly QuoteModel[];
  now: () => number;
  readiness: () => QuoteReadiness;
  signal?: AbortSignal;
  promoLedger?: PromoRedemptionLedger;
}
// The one definition of two selections naming the same listed model: exact canonical equality.
export function sameSelection(left: ModelSelection, right: ModelSelection) {
  return canonicalJson(left) === canonicalJson(right);
}
function checkPricing(
  query: OfferQuery,
  model: PublicModelV2,
  prices: TokenPricesV2,
  maxAtomic: string,
  minimum?: TokenPricesV2,
) {
  const listed = model.pricing;
  if (
    query.params.network !== listed.network ||
    query.params.asset !== listed.asset ||
    (minimum && !withinPriceCeilingsV2(minimum, prices)) ||
    !withinPriceCeilingsV2(prices, query.params.priceCeilings)
  )
    return controlFail(CONTROL_CODES.POLICY);
  const free =
    BigInt(prices.inputAtomicPerMtok) === 0n &&
    BigInt(prices.outputAtomicPerMtok) === 0n;
  if (
    (free && maxAtomic !== '0') ||
    (!free && BigInt(maxAtomic) === 0n) ||
    BigInt(maxAtomic) > BigInt(query.params.maxAtomic)
  )
    return controlFail(CONTROL_CODES.POLICY);
}
export function catalogListing(
  catalog: PublicCatalogV2,
  selection: ModelSelection,
) {
  return catalog.models.find((item) =>
    sameSelection(selection, {
      modelId: item.modelId,
      variant: item.variant,
      quantization: item.quantization,
    }),
  );
}

function selectedModel(query: OfferQuery, catalog: PublicCatalogV2) {
  const model = catalogListing(catalog, query.params.selection);
  if (!model) return controlFail(CONTROL_CODES.MODEL);
  if (!model.reasoning.includes(query.params.reasoning))
    return controlFail(CONTROL_CODES.LEVEL);
  if (query.params.maxTokens > model.contextTokens)
    return controlFail(CONTROL_CODES.POLICY);
  return model;
}
async function trustedCatalog(
  context: Pick<QuoteContext, 'catalog' | 'owner' | 'nodeId'>,
  now: number,
) {
  const catalog = await verifyPublicV2(context.catalog, {
    owner: context.owner,
    nodeId: context.nodeId,
    now,
  });
  if (catalog.kind !== PUBLIC_RECORD_KINDS.CATALOG) return controlFail();
  return catalog;
}
function checkReadiness(
  context: QuoteContext,
  state: QuoteReadiness,
  now: number,
) {
  if (context.signal?.aborted) return controlFail(CONTROL_CODES.CANCELLED);
  controlInteger(state.generation);
  controlInteger(state.observedAt);
  controlInteger(state.validUntil);
  if (typeof state.busy !== 'boolean') return controlFail();
  if (state.busy) return controlFail(CONTROL_CODES.BUSY);
  if (state.observedAt > now || state.validUntil <= now)
    return controlFail(CONTROL_CODES.EXPIRED);
}
async function buildQuote(
  query: OfferQuery,
  context: QuoteContext,
  state: QuoteReadiness,
  catalog: PublicCatalogV2,
  now: number,
): Promise<InferenceOfferV2> {
  const digest = await catalogDigestV2(catalog);
  if (digest !== query.params.catalogDigest)
    return controlFail(CONTROL_CODES.STALE);
  const listed = selectedModel(query, catalog);
  const mapped = context.models.find((item) =>
    sameSelection(item.selection, query.params.selection),
  );
  if (!mapped) return controlFail(CONTROL_CODES.MODEL);
  if (
    mapped.model.contextTokens !== listed.contextTokens ||
    mapped.model.contextTokens < query.params.maxTokens ||
    (mapped.maxOutputTokens !== undefined &&
      query.params.maxTokens > mapped.maxOutputTokens)
  )
    return controlFail(CONTROL_CODES.POLICY);
  if (!mapped.reasoning.includes(query.params.reasoning))
    return controlFail(CONTROL_CODES.LEVEL);
  const free =
    BigInt(listed.pricing.inputAtomicPerMtok) === 0n &&
    BigInt(listed.pricing.outputAtomicPerMtok) === 0n;
  const promo = await promoDiscountBps(query, context, now);
  const discountBps = promo?.discountBps;
  const window = free ? undefined : context.blockWindow;
  const agreed = agreedOptions(query, mapped, window);
  const prices = quotedPrices(listed, agreed, mapped, discountBps);
  if (free && mapped.promoRequired && discountBps === undefined)
    return controlFail(CONTROL_CODES.POLICY);
  const maxAtomic = free ? '0' : query.params.maxAtomic;
  checkPricing(query, listed, prices, maxAtomic, mapped.minimumPrices);
  if (promo)
    redeemPromoCode(promo, query.params.buyerNodeId, context.promoLedger);
  // Paid payout may be the owner but must differ from transaction signing keys.
  if (!free && [context.feePayer, context.authorizer].includes(context.payTo))
    return controlFail(CONTROL_CODES.POLICY);
  return parseOfferV2({
    ...(context.buyerAccessExpiry !== undefined ? { buyerAccess: true } : {}),
    ...agreed,
    ...baseProfileSelection(listed),
    schemaVersion: CONTROL_RECORD_VERSION,
    protocol: CONTROL_PAID_ALPN,
    owner: context.owner,
    nodeId: context.nodeId,
    buyer: query.params.buyer,
    buyerNodeId: query.params.buyerNodeId,
    requestId: query.requestId,
    requestDigest: await controlRequestDigest(query),
    catalogDigest: digest,
    selection: query.params.selection,
    reasoning: query.params.reasoning,
    network: query.params.network,
    mint: query.params.asset,
    payTo: context.payTo,
    feePayer: context.feePayer,
    authorizer: context.authorizer,
    issuedAt: now,
    expiresAt: Math.min(
      context.buyerAccessExpiry ?? Number.MAX_SAFE_INTEGER,
      now + CONTROL_LIMITS.quoteLifetimeMs,
      catalog.expiresAt,
      state.validUntil,
    ),
    endpoint: context.endpoint,
    relayOnly: context.relayOnly,
    prices,
    maxAtomic,
    maxTokens: query.params.maxTokens,
    model: mapped.model,
    capabilities: mapped.capabilities,
    meteringMode: mapped.meteringMode,
    availability: { state: CONTROL_AVAILABILITY, observedAt: state.observedAt },
  });
}
// Copies only contract fields so later canonical comparison sees validated values.
function readReadiness(context: QuoteContext): QuoteReadiness {
  const current = context.readiness();
  return {
    generation: current.generation,
    busy: current.busy,
    observedAt: current.observedAt,
    validUntil: current.validUntil,
  };
}
// Returns undefined for a noncanonical caller catalog instead of an untyped canonicalJson error.
function catalogSnapshot(catalog: unknown): string | undefined {
  try {
    return canonicalJson(catalog);
  } catch {
    return undefined;
  }
}
function unchangedReadiness(
  context: QuoteContext,
  initial: QuoteReadiness,
  now: number,
) {
  const current = readReadiness(context);
  checkReadiness(context, current, now);
  if (canonicalJson(current) !== canonicalJson(initial))
    return controlFail(CONTROL_CODES.STALE);
}
export async function createControlQuote(
  value: unknown,
  context: QuoteContext,
  signer: Signer,
): Promise<SignedOfferV2> {
  const query = parseOfferQuery(value, context.remoteNodeId);
  const now = controlInteger(context.now());
  const initialCatalog = catalogSnapshot(context.catalog) ?? controlFail();
  const catalog = await trustedCatalog(context, now);
  // Selection refusal precedes availability observations, signing and all runtime work.
  const selected = selectedModel(query, catalog);
  if (baseProfileSelection(selected).profile !== query.params.profile) {
    const current =
      query.params.catalogDigest === (await catalogDigestV2(catalog));
    return controlFail(current ? CONTROL_CODES.POLICY : CONTROL_CODES.STALE);
  }
  const mapped = context.models.find((item) =>
    sameSelection(item.selection, query.params.selection),
  );
  if (!mapped) return controlFail(CONTROL_CODES.MODEL);
  if (!mapped.reasoning.includes(query.params.reasoning))
    return controlFail(CONTROL_CODES.LEVEL);
  if (query.params.tools && !mapped.tools)
    return controlFail(CONTROL_CODES.TOOLS);
  if (
    query.params.inputTokens !== undefined &&
    !readsInTime(
      query.params.inputTokens,
      query.params.maxTokens,
      mapped.readingTokensPerSecond?.(),
    )
  )
    return controlFail(CONTROL_CODES.TOO_SLOW);
  const state = readReadiness(context);
  checkReadiness(context, state, now);
  const offer = await buildQuote(query, context, state, catalog, now);
  unchangedReadiness(context, state, controlInteger(context.now()));
  // Capture signed data, recheck after asynchronous signing, and never publish a cancelled/stale result.
  const signed = await signOfferV2(offer, signer);
  const finishedAt = controlInteger(context.now());
  unchangedReadiness(context, state, finishedAt);
  if (
    finishedAt >= offer.expiresAt ||
    catalogSnapshot(context.catalog) !== initialCatalog
  )
    return controlFail(CONTROL_CODES.STALE);
  return signed;
}
export async function acceptControlQuote(
  value: unknown,
  request: unknown,
  trust: {
    owner: string;
    nodeId: string;
    now: number;
    catalog: SignedPublicV2;
    relayAllowed: (origin: string) => boolean;
  },
): Promise<InferenceOfferV2> {
  const query = parseOfferQuery(request);
  const offer = await verifyOfferV2(value, trust);
  const catalog = await trustedCatalog(trust, trust.now);
  if (
    offer.requestId !== query.requestId ||
    offer.profile !== query.params.profile ||
    offer.requestDigest !== (await controlRequestDigest(query)) ||
    offer.buyer !== query.params.buyer ||
    offer.buyerNodeId !== query.params.buyerNodeId ||
    offer.catalogDigest !== query.params.catalogDigest ||
    offer.catalogDigest !== (await catalogDigestV2(catalog)) ||
    !sameSelection(offer.selection, query.params.selection) ||
    offer.reasoning !== query.params.reasoning ||
    offer.maxTokens !== query.params.maxTokens ||
    offer.network !== query.params.network ||
    offer.mint !== query.params.asset ||
    (query.params.tools && offer.blockWindow !== undefined) ||
    offer.options?.some((name) => !query.params.options?.includes(name)) ||
    offer.expiresAt > catalog.expiresAt
  )
    return controlFail(CONTROL_CODES.POLICY);
  const model = selectedModel(query, catalog);
  if (offer.profile !== baseProfileSelection(model).profile)
    return controlFail(CONTROL_CODES.POLICY);
  let expected = tokenPricesOf(model);
  if (query.params.promoCode !== undefined) {
    const payload = await verifyPromoDiscount(
      query.params.promoCode,
      trust.owner,
      trust.now,
    );
    expected = discountPricesV2(expected, payload.discountBps);
  }
  checkPricing(query, model, offer.prices, offer.maxAtomic);
  if (
    offer.prices.inputAtomicPerMtok !== expected.inputAtomicPerMtok ||
    offer.prices.outputAtomicPerMtok !== expected.outputAtomicPerMtok ||
    offer.model.contextTokens < offer.maxTokens ||
    offer.model.contextTokens !== model.contextTokens
  )
    return controlFail(CONTROL_CODES.POLICY);
  if (offer.endpoint.relayUrl && !trust.relayAllowed(offer.endpoint.relayUrl))
    return controlFail(CONTROL_CODES.POLICY);
  return offer;
}
