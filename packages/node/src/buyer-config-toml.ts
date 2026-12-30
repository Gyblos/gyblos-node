import { parse, TomlError } from 'smol-toml';

import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { parseHttpsOrigin } from '@gyblos/protocol/https-peer';

import {
  BUYER_CONFIG_LIMITS,
  BUYER_CONFIG_TOML_CODES,
  BUYER_CONFIG_VERSION,
  CHANNEL_WHEN_EXHAUSTED,
  RETIRED_CHANNEL_KEYS,
  type ChannelWhenExhausted,
  type RetiredChannelKey,
} from './buyer-init-constants';
import {
  array,
  BuyerConfigTomlError,
  fail,
  flag,
  integer,
  numbers,
  optionalText,
  record,
  table,
  text,
  usdc,
  usdcOut,
  type Table,
} from './config-toml-values';

export { array, BuyerConfigTomlError, record, text, usdcOut, type Table };

const MAX_DEPTH = 8;
const ROOT_KEYS = [
  'version',
  'request',
  'channels',
  'sellers',
  'confirmed_listings',
  'pinned_node_id',
  'discovery',
  'identity',
  'routing',
  'models',
  'catalog_models',
  'quote_window_ms',
  'failover',
  'promo_code',
] as const;
const REQUEST_KEYS = [
  'selection',
  'reasoning',
  'lowest_reasoning',
  'network',
  'asset',
  'max_tokens',
  'max_usdc',
  'price_ceilings',
  'minimum_badge',
  'retention',
] as const;
const SELECTION_KEYS = ['model_id', 'variant', 'quantization'] as const;
const PRICE_KEYS = ['input_usdc_per_mtok', 'output_usdc_per_mtok'] as const;
const CHANNEL_KEYS = [
  'automatic',
  'deposit_usdc',
  'when_exhausted',
  'continue_budget_usdc',
  'max_channels',
  'lifetime_ms',
  'withdraw_delay_seconds',
] as const;
const SELLER_KEYS = [
  'owner',
  'node_id',
  'relay_url',
  'direct_addresses',
  'https_origin',
  'iroh_available',
  'manual_trust',
  'withdrawal',
] as const;
const CONFIRMED_LISTING_KEYS = [
  'owner',
  'node_id',
  'model_id',
  'input_usdc_per_mtok',
  'output_usdc_per_mtok',
] as const;
const DISCOVERY_KEYS = ['base_url', 'max_pages', 'open', 'paid_auto'] as const;
const IDENTITY_KEYS = ['rpc_url', 'reuse_ms'] as const;
const ROUTING_KEYS = [
  'on_busy',
  'allow_pinned_fallback',
  'allow_higher_price_fallback',
  'queue_wait_ms',
] as const;
const MODEL_KEYS = ['id', 'aliases', 'selection', 'max_tokens'] as const;

function selectionToInternal(value: unknown): Table {
  const row = table(value, SELECTION_KEYS);
  return {
    modelId: text(row.model_id),
    variant: optionalText(row, 'variant'),
    quantization: optionalText(row, 'quantization'),
  };
}
function pricesToInternal(value: unknown): Table {
  const row = table(value, [...PRICE_KEYS, 'cached_input_usdc_per_mtok']);
  return {
    inputAtomicPerMtok: usdc(row.input_usdc_per_mtok),
    outputAtomicPerMtok: usdc(row.output_usdc_per_mtok),
    ...(row.cached_input_usdc_per_mtok !== undefined && {
      cachedInputAtomicPerMtok: usdc(row.cached_input_usdc_per_mtok),
    }),
  };
}
function requestToInternal(value: unknown): Table {
  const row = table(value, REQUEST_KEYS);
  return {
    selection: selectionToInternal(row.selection),
    reasoning: text(row.reasoning),
    lowestReasoning: optionalText(row, 'lowest_reasoning'),
    network: text(row.network),
    asset: text(row.asset),
    maxTokens: integer(row.max_tokens),
    maxAtomic: usdc(row.max_usdc),
    priceCeilings: pricesToInternal(row.price_ceilings),
    minimumBadge: text(row.minimum_badge),
    retention: array(row.retention).map(text),
  };
}
function whenExhausted(value: unknown): ChannelWhenExhausted {
  const mode = text(value);
  for (const option of Object.values(CHANNEL_WHEN_EXHAUSTED))
    if (mode === option) return option;
  return fail();
}
function channelCount(value: unknown): number {
  const count = integer(value);
  if (count < 1 || count > BATCH_SESSION_DEFAULTS.maxSessions) fail();
  return count;
}
function channelsToInternal(value: unknown): Table {
  if (
    value &&
    typeof value === 'object' &&
    Object.hasOwn(value, RETIRED_CHANNEL_KEYS.CHANNEL_ID)
  )
    throw new BuyerConfigTomlError(BUYER_CONFIG_TOML_CODES.CHANNEL_ID_RETIRED);
  if (
    value &&
    typeof value === 'object' &&
    Object.hasOwn(value, RETIRED_CHANNEL_KEYS.TOTAL_DEPOSIT)
  )
    throw new BuyerConfigTomlError(
      BUYER_CONFIG_TOML_CODES.TOTAL_DEPOSIT_RETIRED,
    );
  const row = table(value, CHANNEL_KEYS);
  const session: Table = {
    depositAtomic: usdc(row.deposit_usdc),
    lifetimeMs: integer(row.lifetime_ms),
  };
  if (row.automatic !== undefined)
    session.automaticChannels = flag(row.automatic);
  if (row.withdraw_delay_seconds !== undefined)
    session.withdrawDelaySeconds = integer(row.withdraw_delay_seconds);
  if (row.max_channels !== undefined)
    session.maxChannels = channelCount(row.max_channels);
  if (row.when_exhausted !== undefined) {
    const mode = whenExhausted(row.when_exhausted);
    session.whenExhausted = mode;
    if (mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE) {
      if (row.continue_budget_usdc === undefined) fail();
      session.renewalBudgetAtomic = usdc(row.continue_budget_usdc);
    } else if (row.continue_budget_usdc !== undefined)
      session.savedRenewalBudgetAtomic = usdc(row.continue_budget_usdc);
  } else if (row.continue_budget_usdc !== undefined) fail();
  return withExhaustedChannelPolicy(session);
}
export interface BuyerConfigParseOptions {
  removeRetired?: boolean;
}
function withoutRetiredChannelKeys(document: unknown) {
  const root = record(document);
  if (root.channels === undefined) return { document: root, removed: [] };
  const channels = { ...record(root.channels) };
  const removed = Object.values(RETIRED_CHANNEL_KEYS).filter((key) =>
    Object.hasOwn(channels, key),
  );
  for (const key of removed) delete channels[key];
  return { document: { ...root, channels }, removed };
}
export function retiredSessionFields(session: Table): RetiredChannelKey[] {
  return [
    ...(session.fundedChannelId !== undefined
      ? [RETIRED_CHANNEL_KEYS.CHANNEL_ID]
      : []),
    ...(session.totalDepositAtomic !== undefined
      ? [RETIRED_CHANNEL_KEYS.TOTAL_DEPOSIT]
      : []),
  ];
}
export function withoutRetiredSessionFields(session: Table): Table {
  const {
    fundedChannelId: _channel,
    totalDepositAtomic: _total,
    ...rest
  } = session;
  return rest;
}
export function withExhaustedChannelPolicy(session: Table): Table {
  if (session.fundedChannelId !== undefined)
    throw new BuyerConfigTomlError(BUYER_CONFIG_TOML_CODES.CHANNEL_ID_RETIRED);
  if (session.totalDepositAtomic !== undefined)
    throw new BuyerConfigTomlError(
      BUYER_CONFIG_TOML_CODES.TOTAL_DEPOSIT_RETIRED,
    );
  if (session.whenExhausted !== undefined) return session;
  return {
    ...session,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    renewalBudgetAtomic:
      session.renewalBudgetAtomic ??
      BUYER_SESSION_DEFAULT_POLICY.renewalBudgetAtomic,
  };
}
export function sellerHttpsSettings(
  origin: unknown,
  iroh: unknown,
  relay: string | null,
  direct: readonly unknown[],
): { httpsOrigin?: string; irohAvailable?: true } {
  if (iroh !== undefined && (iroh !== true || origin === undefined)) fail();
  if (origin === undefined) return {};
  try {
    const httpsOrigin = parseHttpsOrigin(origin);
    return iroh || relay || direct.length
      ? { httpsOrigin, irohAvailable: true }
      : { httpsOrigin };
  } catch {
    return fail();
  }
}
function sellerToInternal(value: unknown): Table {
  const row = table(value, SELLER_KEYS);
  const relay = optionalText(row, 'relay_url');
  const direct =
    row.https_origin !== undefined && row.direct_addresses === undefined
      ? []
      : array(row.direct_addresses).map(text);
  return {
    owner: text(row.owner),
    nodeId: text(row.node_id),
    relayUrl: relay,
    directAddresses: direct,
    ...sellerHttpsSettings(row.https_origin, row.iroh_available, relay, direct),
    ...(row.manual_trust !== undefined && {
      manualTrust: flag(row.manual_trust),
    }),
    ...(row.withdrawal !== undefined && {
      withdrawal: numbers(row.withdrawal),
    }),
  };
}
function confirmedListingRows(value: unknown) {
  const rows = array(value);
  if (rows.length > BUYER_CONFIG_LIMITS.confirmedListings) fail();
  const listings = rows.map(confirmedListingToInternal);
  const keys = new Set(
    listings.map((row) => JSON.stringify([row.owner, row.nodeId, row.modelId])),
  );
  if (keys.size !== listings.length) fail();
  return listings;
}
function confirmedListingToInternal(value: unknown): Table {
  const row = table(value, CONFIRMED_LISTING_KEYS);
  return {
    owner: text(row.owner),
    nodeId: text(row.node_id),
    modelId: text(row.model_id),
    inputAtomicPerMtok: usdc(row.input_usdc_per_mtok),
    outputAtomicPerMtok: usdc(row.output_usdc_per_mtok),
  };
}
function discoveryToInternal(value: unknown): Table {
  const row = table(value, DISCOVERY_KEYS);
  const out: Table = {};
  if (row.base_url !== undefined) out.baseUrl = text(row.base_url);
  if (row.max_pages !== undefined) out.maxPages = integer(row.max_pages);
  if (row.open !== undefined) {
    if (row.open !== true) fail();
    out.open = true;
  }
  if (row.paid_auto !== undefined) {
    if (row.paid_auto !== true) fail();
    out.paidAuto = true;
  }
  return out;
}
function identityToInternal(value: unknown): Table {
  const row = table(value, IDENTITY_KEYS);
  return {
    rpcUrl: text(row.rpc_url),
    ...(row.reuse_ms !== undefined && { reuseMs: integer(row.reuse_ms) }),
  };
}
function routingToInternal(value: unknown): Table {
  const row = table(value, ROUTING_KEYS);
  return {
    ...(row.on_busy !== undefined && { onBusy: text(row.on_busy) }),
    ...(row.allow_pinned_fallback !== undefined && {
      allowPinnedFallback: flag(row.allow_pinned_fallback),
    }),
    ...(row.allow_higher_price_fallback !== undefined && {
      allowHigherPriceFallback: flag(row.allow_higher_price_fallback),
    }),
    ...(row.queue_wait_ms !== undefined && {
      queueWaitMs: integer(row.queue_wait_ms),
    }),
  };
}
function modelToInternal(value: unknown): Table {
  const row = table(value, MODEL_KEYS);
  return {
    id: text(row.id),
    ...(row.aliases !== undefined && { aliases: array(row.aliases).map(text) }),
    selection: selectionToInternal(row.selection),
    ...(row.max_tokens !== undefined && { maxTokens: integer(row.max_tokens) }),
  };
}
function toInternal(document: unknown): Table {
  const root = table(document, ROOT_KEYS);
  if (
    root.version === undefined ||
    integer(root.version) !== BUYER_CONFIG_VERSION
  )
    fail();
  return {
    request: requestToInternal(root.request),
    sellers: array(root.sellers).map(sellerToInternal),
    ...(root.confirmed_listings !== undefined && {
      confirmedListings: confirmedListingRows(root.confirmed_listings),
    }),
    ...(root.channels !== undefined && {
      session: channelsToInternal(root.channels),
    }),
    ...(root.pinned_node_id !== undefined && {
      pinnedNodeId: text(root.pinned_node_id),
    }),
    ...(root.discovery !== undefined && {
      discovery: discoveryToInternal(root.discovery),
    }),
    ...(root.identity !== undefined && {
      identity: identityToInternal(root.identity),
    }),
    ...(root.routing !== undefined && {
      routing: routingToInternal(root.routing),
    }),
    ...(root.models !== undefined && {
      models: array(root.models).map(modelToInternal),
    }),
    ...(root.catalog_models !== undefined && {
      catalogModels: flag(root.catalog_models) ? true : fail(),
    }),
    ...(root.quote_window_ms !== undefined && {
      quoteWindowMs: integer(root.quote_window_ms),
    }),
    ...(root.failover !== undefined && { failover: text(root.failover) }),
    ...(root.promo_code !== undefined && { promoCode: text(root.promo_code) }),
  };
}

export function parseBuyerConfigTomlDocument(
  source: string,
  options: BuyerConfigParseOptions = {},
): { value: Table; removed: RetiredChannelKey[] } {
  let document: unknown;
  try {
    document = parse(source, {
      unsafeKeyBehaviour: 'throw',
      maxDepth: MAX_DEPTH,
      integersAsBigInt: true,
    });
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    fail();
  }
  if (!options.removeRetired)
    return { value: toInternal(document), removed: [] };
  const kept = withoutRetiredChannelKeys(document);
  return { value: toInternal(kept.document), removed: kept.removed };
}
export function parseBuyerConfigToml(
  source: string,
  options: BuyerConfigParseOptions = {},
): Table {
  return parseBuyerConfigTomlDocument(source, options).value;
}
