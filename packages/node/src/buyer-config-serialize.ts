import { stringify } from 'smol-toml';

import { array, record, text, usdcOut, type Table } from './buyer-config-toml';
import {
  BUYER_CONFIG_VERSION,
  CHANNEL_WHEN_EXHAUSTED,
} from './buyer-init-constants';
import { sellerHttpsSettings } from './config-toml-values';

function selectionFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    model_id: text(row.modelId),
    ...(row.variant !== null &&
      row.variant !== undefined && { variant: text(row.variant) }),
    ...(row.quantization !== null &&
      row.quantization !== undefined && {
        quantization: text(row.quantization),
      }),
  };
}
function requestFromInternal(value: unknown): Table {
  const row = record(value);
  const ceilings = record(row.priceCeilings);
  return {
    selection: selectionFromInternal(row.selection),
    reasoning: text(row.reasoning),
    ...(row.lowestReasoning !== null &&
      row.lowestReasoning !== undefined && {
        lowest_reasoning: text(row.lowestReasoning),
      }),
    network: text(row.network),
    asset: text(row.asset),
    max_tokens: row.maxTokens,
    max_usdc: usdcOut(row.maxAtomic),
    price_ceilings: {
      input_usdc_per_mtok: usdcOut(ceilings.inputAtomicPerMtok),
      output_usdc_per_mtok: usdcOut(ceilings.outputAtomicPerMtok),
      ...(ceilings.cachedInputAtomicPerMtok !== undefined && {
        cached_input_usdc_per_mtok: usdcOut(ceilings.cachedInputAtomicPerMtok),
      }),
    },
    minimum_badge: text(row.minimumBadge),
    retention: array(row.retention),
  };
}
function confirmedListingFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    owner: text(row.owner),
    node_id: text(row.nodeId),
    model_id: text(row.modelId),
    input_usdc_per_mtok: usdcOut(row.inputAtomicPerMtok),
    output_usdc_per_mtok: usdcOut(row.outputAtomicPerMtok),
  };
}
function channelsFromInternal(value: unknown): Table {
  const row = record(value);
  const out: Table = { deposit_usdc: usdcOut(row.depositAtomic) };
  if (row.automaticChannels !== undefined)
    out.automatic = row.automaticChannels;
  if (row.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK) {
    out.when_exhausted = CHANNEL_WHEN_EXHAUSTED.ASK;
  } else if (row.renewalBudgetAtomic !== undefined) {
    out.when_exhausted = CHANNEL_WHEN_EXHAUSTED.CONTINUE;
    out.continue_budget_usdc = usdcOut(row.renewalBudgetAtomic);
  } else if (row.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP) {
    out.when_exhausted = CHANNEL_WHEN_EXHAUSTED.STOP;
  }
  if (row.savedRenewalBudgetAtomic !== undefined)
    out.continue_budget_usdc = usdcOut(row.savedRenewalBudgetAtomic);
  if (row.maxChannels !== undefined) out.max_channels = row.maxChannels;
  out.lifetime_ms = row.lifetimeMs;
  if (row.withdrawDelaySeconds !== undefined)
    out.withdraw_delay_seconds = row.withdrawDelaySeconds;
  return out;
}
function sellerFromInternal(value: unknown): Table {
  const row = record(value);
  const relay =
    row.relayUrl === null || row.relayUrl === undefined
      ? null
      : text(row.relayUrl);
  const direct =
    row.httpsOrigin !== undefined && row.directAddresses === undefined
      ? []
      : array(row.directAddresses);
  const { httpsOrigin, irohAvailable } = sellerHttpsSettings(
    row.httpsOrigin,
    row.irohAvailable,
    relay,
    direct,
  );
  return {
    owner: text(row.owner),
    node_id: text(row.nodeId),
    ...(httpsOrigin && { https_origin: httpsOrigin }),
    ...(relay && { relay_url: relay }),
    direct_addresses: direct,
    ...(irohAvailable && !relay && !direct.length && { iroh_available: true }),
    ...(row.manualTrust !== undefined && { manual_trust: row.manualTrust }),
    ...(row.withdrawal !== undefined && { withdrawal: row.withdrawal }),
  };
}
function discoveryFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    ...(row.baseUrl !== undefined && { base_url: text(row.baseUrl) }),
    ...(row.maxPages !== undefined && { max_pages: row.maxPages }),
    ...(row.open !== undefined && { open: true }),
    ...(row.paidAuto !== undefined && { paid_auto: true }),
  };
}
function identityFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    rpc_url: text(row.rpcUrl),
    ...(row.reuseMs !== undefined && { reuse_ms: row.reuseMs }),
  };
}
function routingFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    ...(row.onBusy !== undefined && { on_busy: row.onBusy }),
    ...(row.allowPinnedFallback !== undefined && {
      allow_pinned_fallback: row.allowPinnedFallback,
    }),
    ...(row.allowHigherPriceFallback !== undefined && {
      allow_higher_price_fallback: row.allowHigherPriceFallback,
    }),
    ...(row.queueWaitMs !== undefined && { queue_wait_ms: row.queueWaitMs }),
  };
}
function modelFromInternal(value: unknown): Table {
  const row = record(value);
  return {
    id: text(row.id),
    ...(row.aliases !== undefined && { aliases: array(row.aliases) }),
    selection: selectionFromInternal(row.selection),
    ...(row.maxTokens !== undefined && { max_tokens: row.maxTokens }),
  };
}
function fromInternal(value: unknown): Table {
  const row = record(value);
  return {
    version: BUYER_CONFIG_VERSION,
    request: requestFromInternal(row.request),
    ...(row.session !== undefined && {
      channels: channelsFromInternal(row.session),
    }),
    sellers: array(row.sellers).map(sellerFromInternal),
    ...(row.confirmedListings !== undefined && {
      confirmed_listings: array(row.confirmedListings).map(
        confirmedListingFromInternal,
      ),
    }),
    ...(row.pinnedNodeId !== undefined && { pinned_node_id: row.pinnedNodeId }),
    ...(row.discovery !== undefined && {
      discovery: discoveryFromInternal(row.discovery),
    }),
    ...(row.identity !== undefined && {
      identity: identityFromInternal(row.identity),
    }),
    ...(row.routing !== undefined && {
      routing: routingFromInternal(row.routing),
    }),
    ...(row.models !== undefined && {
      models: array(row.models).map(modelFromInternal),
    }),
    ...(row.catalogModels !== undefined && { catalog_models: true }),
    ...(row.quoteWindowMs !== undefined && {
      quote_window_ms: row.quoteWindowMs,
    }),
    ...(row.failover !== undefined && { failover: row.failover }),
    ...(row.promoCode !== undefined && { promo_code: row.promoCode }),
  };
}

export function serializeBuyerConfigDocument(value: unknown): string {
  return stringify(fromInternal(value));
}
