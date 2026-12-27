// Reads an opt-in static candidate list and buyer policy, never remote discovery or seller claims.
// Endpoint identities are operator trust inputs; signed public records remain separately verified.
import {
  BATCH_SESSION_DEFAULTS,
  BUYER_DEPOSIT_MINIMUM_HINT,
} from '@gyblos/config/batch-session';
import {
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { SELLER_BADGES, SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  selectSellers,
  type SellerRequest,
} from '@gyblos/core/seller-selection';
import type { QuestionBound } from '@gyblos/node/buyer-routing';
import {
  parseBuyerSessionPolicy,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import {
  DATA_RETENTION,
  PROMO_CODE,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlHex,
  controlInteger,
  controlNetwork,
  controlObject,
  controlReasoning,
  controlText,
} from '@gyblos/protocol/control-validation';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';
import { parsePromoCodeToken } from '@gyblos/protocol/promo-code';
import { parsePublicV2 } from '@gyblos/protocol/public-v2';

import { BUYER_SELECTION, BUYER_SELECTION_CODES } from './constants';
import {
  parseBuyerDiscoveryConfig,
  type BuyerDiscoveryConfig,
} from './discovery-config';
import {
  parseBuyerIdentityConfig,
  type BuyerIdentityConfig,
} from './identity-config';
import {
  findModelRoute,
  parseModelRoutes,
  routedRequest,
  type ModelRoute,
} from './model-routes';

export class BuyerSelectionError extends Error {
  constructor(
    readonly code: (typeof BUYER_SELECTION_CODES)[keyof typeof BUYER_SELECTION_CODES],
  ) {
    super(
      code === BUYER_SELECTION_CODES.DEPOSIT_MINIMUM
        ? BUYER_DEPOSIT_MINIMUM_HINT
        : code,
    );
    this.name = 'BuyerSelectionError';
  }
}
export interface StaticControlSeller {
  owner: string;
  nodeId: string;
  httpsOrigin?: string;
  irohAvailable?: boolean;
  relayUrl: string | null;
  directAddresses: string[];
  withdrawal?: SignedPublicV2;
  manualTrust?: boolean;
}
export const BUYER_FAILOVER = { SAFE: 'safe', NEVER: 'never' } as const;
export type BuyerFailover =
  (typeof BUYER_FAILOVER)[keyof typeof BUYER_FAILOVER];
export interface ConfirmedListing {
  owner: string;
  nodeId: string;
  modelId: string;
  inputAtomicPerMtok: string;
  outputAtomicPerMtok: string;
}
export type { QuestionBound };
export interface BuyerSelectionConfig {
  routing?: BuyerRoutingPolicy;
  session?: BuyerSessionPolicy;
  request: SellerRequest;
  sellers: StaticControlSeller[];
  confirmedListings?: ConfirmedListing[];
  pinnedNodeId?: string;
  filePinned?: true;
  discovery?: BuyerDiscoveryConfig;
  identity?: BuyerIdentityConfig;
  // Milliseconds quotes may race; when absent, the caller's windowMs, else BUYER_SELECTION.windowMs.
  quoteWindowMs?: number;
  // The models the endpoint serves by name; when absent, request.selection is the one model.
  models?: ModelRoute[];
  catalogModels?: true;
  // "safe" (the default): a free request whose seller failed after the prompt was sent, before any
  // visible text, goes to another seller, so the prompt may reach two sellers. "never" keeps it on one.
  failover?: BuyerFailover;
  previousSeller?: string;
  // Set per request: that seller, while its prompt cache likely still holds the conversation.
  warmSeller?: string;
  promoCode?: string;
  awaitClosed?: true;
  question?: QuestionBound;
  unlisted?: ReadonlySet<string>;
}
function parseRequest(value: unknown): SellerRequest {
  const row = controlObject(value, [
    'selection',
    'reasoning',
    'lowestReasoning',
    'network',
    'asset',
    'maxTokens',
    'maxAtomic',
    'priceCeilings',
    'minimumBadge',
    'retention',
  ]);
  const selection = controlObject(row.selection, [
    'modelId',
    'variant',
    'quantization',
  ]);
  // Until a real badge source exists, config cannot elevate checkability.
  if (row.minimumBadge !== SELLER_BADGES.DECLARED_USAGE)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  const retention = controlArray(
    row.retention,
    Object.keys(DATA_RETENTION).length,
  ).map((value) => {
    for (const item of Object.values(DATA_RETENTION))
      if (value === item) return item;
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  });
  return {
    selection: {
      modelId: controlText(selection.modelId),
      variant:
        selection.variant === null ? null : controlText(selection.variant),
      quantization:
        selection.quantization === null
          ? null
          : controlText(selection.quantization),
    },
    reasoning: controlReasoning(row.reasoning),
    lowestReasoning:
      row.lowestReasoning === null
        ? null
        : controlReasoning(row.lowestReasoning),
    network: controlNetwork(row.network),
    asset: controlAddress(row.asset),
    maxTokens: controlInteger(row.maxTokens, 1),
    maxAtomic: controlAtomic(row.maxAtomic),
    priceCeilings: parseTokenPricesV2(row.priceCeilings),
    minimumBadge: SELLER_BADGES.DECLARED_USAGE,
    retention,
  };
}
function parseStaticSeller(value: unknown): StaticControlSeller {
  const seller = optionalObject(
    value,
    ['owner', 'nodeId', 'relayUrl', 'directAddresses'],
    ['withdrawal', 'manualTrust'],
  );
  const result: StaticControlSeller = {
    owner: controlAddress(seller.owner),
    nodeId: controlHex(seller.nodeId),
    relayUrl:
      seller.relayUrl === null
        ? null
        : controlText(seller.relayUrl, BUYER_SELECTION.endpointCharacters),
    directAddresses: controlArray(
      seller.directAddresses,
      BUYER_SELECTION.directAddresses,
    ).map((value) =>
      controlText(value, BUYER_SELECTION.directAddressCharacters),
    ),
  };
  if (seller.manualTrust !== undefined) {
    if (typeof seller.manualTrust !== 'boolean')
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    result.manualTrust = seller.manualTrust;
  }
  // Full signature, shape and exact-catalog validation is done before selection, not here.
  if (seller.withdrawal !== undefined) {
    const signed = controlObject(seller.withdrawal, ['record', 'signature']);
    result.withdrawal = {
      record: parseWithdrawal(signed.record),
      signature: controlText(
        signed.signature,
        BUYER_SELECTION.signatureHexCharacters,
      ),
    };
  }
  return result;
}
function configuredSession(value: unknown) {
  if (
    typeof value === 'object' &&
    value !== null &&
    'depositAtomic' in value &&
    BigInt(controlAtomic(value.depositAtomic)) <
      BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)
  )
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.DEPOSIT_MINIMUM);
  return parseBuyerSessionPolicy(value);
}

function parseConfirmedListing(value: unknown): ConfirmedListing {
  const row = optionalObject(
    value,
    ['owner', 'nodeId', 'modelId', 'inputAtomicPerMtok', 'outputAtomicPerMtok'],
    [],
  );
  return {
    owner: controlAddress(row.owner),
    nodeId: controlHex(row.nodeId),
    modelId: controlText(row.modelId),
    inputAtomicPerMtok: controlAtomic(row.inputAtomicPerMtok),
    outputAtomicPerMtok: controlAtomic(row.outputAtomicPerMtok),
  };
}

function parseConfirmedListings(value: unknown): ConfirmedListing[] {
  return controlArray(value, BUYER_SELECTION.maxConfirmedListings).map(
    parseConfirmedListing,
  );
}
const SELECTION_OPTIONAL_KEYS = [
  'pinnedNodeId',
  'discovery',
  'identity',
  'quoteWindowMs',
  'session',
  'routing',
  'models',
  'catalogModels',
  'failover',
  'promoCode',
  'confirmedListings',
];
export function parseBuyerSelectionConfig(
  value: unknown,
): BuyerSelectionConfig {
  try {
    const row = optionalObject(
      value,
      ['request', 'sellers'],
      SELECTION_OPTIONAL_KEYS,
    );
    const request = parseRequest(row.request);
    if (row.catalogModels !== undefined && row.catalogModels !== true)
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    const models =
      row.models === undefined
        ? undefined
        : parseModelRoutes(row.models, request);
    // buyer:chat asks for the request's own model, so a list must serve it by name.
    if (models && !findModelRoute(models, request.selection.modelId))
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    // Every model's request must be one selection accepts, as the single request always had to be.
    for (const model of models ?? [undefined])
      validRequest(routedRequest(request, model));
    const sellers = controlArray(row.sellers, BUYER_SELECTION.maxSellers).map(
      parseStaticSeller,
    );
    const discovery =
      row.discovery === undefined
        ? undefined
        : parseBuyerDiscoveryConfig(row.discovery, request.network);
    // Open discovery trusts no index claim: every seller it adds must prove a registered identity, so it
    // needs `identity`, and it may then start with no configured seller at all.
    validateDiscovery(row, sellers, discovery, request);
    validateCatalogModels(row, discovery);
    return {
      request,
      ...(models ? { models } : {}),
      ...(row.catalogModels === true ? { catalogModels: true as const } : {}),
      ...(row.routing === undefined
        ? {}
        : { routing: parseBuyerRoutingPolicy(row.routing) }),
      ...(row.session === undefined
        ? {}
        : { session: configuredSession(row.session) }),
      sellers,
      ...(row.confirmedListings === undefined
        ? {}
        : { confirmedListings: parseConfirmedListings(row.confirmedListings) }),
      ...(row.identity === undefined
        ? {}
        : { identity: parseBuyerIdentityConfig(row.identity) }),
      ...(discovery ? { discovery } : {}),
      ...(row.pinnedNodeId === undefined
        ? {}
        : { pinnedNodeId: controlHex(row.pinnedNodeId) }),
      ...(row.failover === undefined
        ? {}
        : { failover: parseFailover(row.failover) }),
      ...(row.promoCode === undefined
        ? {}
        : { promoCode: parsePromoCodeField(row.promoCode) }),
      ...(row.quoteWindowMs === undefined
        ? {}
        : {
            quoteWindowMs: controlInteger(
              row.quoteWindowMs,
              BUYER_SELECTION.minWindowMs,
              BUYER_SELECTION.maxWindowMs,
            ),
          }),
    };
  } catch (error) {
    if (error instanceof BuyerSelectionError) throw error;
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
}

function parseFailover(value: unknown): BuyerFailover {
  for (const option of Object.values(BUYER_FAILOVER))
    if (value === option) return option;
  throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
}
function parsePromoCodeField(value: unknown): string {
  try {
    const text = controlText(value, PROMO_CODE.maxTokenCharacters);
    parsePromoCodeToken(text);
    return text;
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
}

function validRequest(request: SellerRequest) {
  const validation = selectSellers({
    request,
    sellers: [],
    stats: new Map(),
    now: 0,
    random: () => 0,
  });
  if (!validation.ok && validation.code === SELLER_SELECTION_CODES.INVALID)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
}
function parseWithdrawal(value: unknown) {
  const record = parsePublicV2(value);
  if (record.kind !== PUBLIC_RECORD_KINDS.WITHDRAWAL)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  return record;
}
function optionalObject(
  value: unknown,
  required: string[],
  optional: string[],
) {
  const present =
    value !== null && typeof value === 'object'
      ? optional.filter((key) => Object.hasOwn(value, key))
      : [];
  return controlObject(value, [...required, ...present]);
}

function validateDiscovery(
  row: Record<string, unknown>,
  sellers: StaticControlSeller[],
  discovery: BuyerSelectionConfig['discovery'],
  request: BuyerSelectionConfig['request'],
) {
  if (
    (discovery?.open && row.identity === undefined) ||
    (discovery?.paidAuto &&
      (sellers.length > 0 || row.pinnedNodeId !== undefined)) ||
    (!sellers.length && !discovery?.open) ||
    new Set(sellers.map((item) => item.nodeId)).size !== sellers.length
  )
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  if (
    (request.maxAtomic !== '0' || discovery?.paidAuto) &&
    row.session === undefined
  )
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.SESSION_REQUIRED);
}

function validateCatalogModels(
  row: Record<string, unknown>,
  discovery: BuyerSelectionConfig['discovery'],
) {
  if (row.catalogModels === true && !discovery)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
}
