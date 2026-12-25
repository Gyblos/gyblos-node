// The context a route's sellers accept, read from their verified catalogs and presence (cached snapshots
// reused) without asking any seller for a quote. /v1/models reports it so agents size prompts.
import {
  fallbackPriceCeilings,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  announcedContext,
  listedContexts,
  listedFree,
  type KnownSeller,
  type SellerRequest,
} from '@gyblos/core/seller-selection';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  FREE_EXECUTION,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { FREE_BUYER } from './constants';
import { connectFreeControl } from './control';
import type { BuyerSessionAccess } from './free-http';
import { routedPolicy, withDiscovered } from './free-route';
import {
  type FreeSelectionOptions,
  type PreparedSelection,
} from './free-selection';
import { buyerIdentityVerification } from './identity';
import { routedRequest, type RoutedModel } from './model-routes';
import { pinnedFallback } from './pinned-policy';
import { openDiscoveryRequest } from './quote-selection';
import { verifiedSnapshots } from './selection';
import type {
  BuyerSelectionConfig,
  StaticControlSeller,
} from './selection-config';
import { referencePrices } from './session-routing';

export interface RouteLimits {
  contextTokens: number;
  paidOnly: boolean;
  reasoning?: ReasoningLevel[];
}

const CARRIED_BYTES_PER_TOKEN = 5;
export const carriedContext = ({ contextTokens, paidOnly }: RouteLimits) =>
  Math.min(
    contextTokens,
    Math.floor(
      (paidOnly ? BATCH_CHANNEL.inputBytes : FREE_EXECUTION.inputBytes) /
        CARRIED_BYTES_PER_TOKEN,
    ),
  );
// What reports a route's context; undefined when no seller's is known.
export type RouteContext<Route extends RoutedModel = RoutedModel> = (
  model: Route,
  signal: AbortSignal,
) => Promise<RouteLimits | undefined>;

type ReachableOffers = {
  request: SellerRequest;
  sellers: readonly KnownSeller[];
  configured: ReadonlySet<string>;
  open: boolean;
  paidAuto?: boolean;
  pinned?: string;
  fallback?: BuyerRoutingPolicy;
  now: number;
};
// The sellers a request may reach, as selection reaches them: configured sellers at the buyer's own
// prices, and, with open discovery, sellers found in the index at the authorized ceilings.
export function routeLimits(input: ReachableOffers): RouteLimits | undefined {
  const reasoning: ReasoningLevel[] = [];
  const contexts: number[] = [];
  let paidOnly = true;
  for (const level of Object.values(REASONING_LEVELS)) {
    const limits = levelLimits({
      ...input,
      request: { ...input.request, reasoning: level, lowestReasoning: null },
    });
    if (!limits) continue;
    reasoning.push(level);
    contexts.push(limits.contextTokens);
    paidOnly &&= limits.paidOnly;
  }
  const contextTokens = announcedContext(contexts);
  return contextTokens === undefined
    ? undefined
    : { contextTokens, paidOnly, reasoning };
}
function levelLimits(input: ReachableOffers): RouteLimits | undefined {
  const isConfigured = (seller: KnownSeller) =>
    input.configured.has(seller.catalog.nodeId);
  const reached = (sellers: readonly KnownSeller[]) => [
    {
      request: input.request,
      sellers: sellers.filter(isConfigured),
      now: input.now,
    },
    ...(input.open
      ? [
          {
            request: openDiscoveryRequest(input.request, input.paidAuto),
            sellers: sellers.filter((seller) => !isConfigured(seller)),
            now: input.now,
          },
        ]
      : []),
  ];
  const pinned = input.pinned
    ? input.sellers.filter((seller) => seller.catalog.nodeId === input.pinned)
    : input.sellers;
  const ceilings =
    input.fallback &&
    pinned[0] &&
    fallbackPriceCeilings(
      input.fallback,
      referencePrices(pinned[0].catalog, input.request, input.now),
      input.request.priceCeilings,
    );
  const replacements = ceilings
    ? listedContexts({
        request: { ...input.request, priceCeilings: ceilings },
        sellers: input.sellers.filter(isConfigured),
        now: input.now,
      })
    : [];
  const contextTokens = announcedContext([
    ...reached(pinned).flatMap(listedContexts),
    ...replacements,
  ]);
  return contextTokens === undefined
    ? undefined
    : { contextTokens, paidOnly: !reached(pinned).some(listedFree) };
}

export function routeReach(
  config: Pick<BuyerSelectionConfig, 'discovery' | 'session' | 'routing'>,
) {
  const router = config.session !== undefined;
  return {
    open:
      config.discovery?.open === true &&
      (!router || config.discovery.paidAuto === true),
    fallback:
      pinnedFallback(config) &&
      config.routing?.onBusy === BUYER_BUSY_POLICIES.REROUTE
        ? config.routing
        : undefined,
  };
}

export async function routeContext(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  model: RoutedModel,
  signal: AbortSignal,
) {
  const now = options.now ?? Date.now;
  const { verifyIdentity, verifyIdentities } = buyerIdentityVerification(
    prepared.identity,
  );
  const request = {
    ...routedRequest(prepared.config.request, model),
    reasoning: REASONING_LEVELS.HIGH,
    lowestReasoning: REASONING_LEVELS.OFF,
  };
  const open = prepared.config.discovery?.open === true;
  const config = await withDiscovered(
    prepared,
    routedPolicy(
      prepared.config,
      new Set(),
      open
        ? openDiscoveryRequest(request, prepared.config.discovery?.paidAuto)
        : request,
    ),
    {
      fetch: options.fetch ?? globalThis.fetch,
      now,
      signal,
      verifyIdentity,
      verifyIdentities,
    },
    // With open discovery, every seller the index lists is read too (a desktop buyer configures none).
    open ? new Set() : undefined,
  );
  const sellers = await verifiedSnapshots(
    config,
    {
      buyer: options.buyer,
      verifyIdentity,
      now,
      // No cooldowns: a seller resting after a failure still bounds what a prompt may need.
      stats: new Map(),
      connect: (seller) => connectFreeControl(seller, options, now),
      ...(options.snapshots ? { snapshots: options.snapshots } : {}),
    },
    signal,
  );
  return routeLimits({
    request,
    sellers,
    configured: new Set(prepared.config.sellers.map((seller) => seller.nodeId)),
    ...routeReach(prepared.config),
    paidAuto: prepared.config.discovery?.paidAuto,
    pinned: prepared.config.pinnedNodeId,
    now: now(),
  });
}

// One read per route and period, shared by the requests that arrive meanwhile: listing models does not
// reach every seller each time. The read has its own deadline, so a caller that leaves does not cut it
// short for the others. A read that finds no context (sellers unreachable, discovery not ready yet) is
// shared only while it runs: the next request reads again.
export function cachedRouteContext(
  read: RouteContext,
  options: { ttlMs: number; timeoutMs: number; now: () => number },
): RouteContext {
  const entries = new Map<
    string,
    { at: number; context: Promise<RouteLimits | undefined> }
  >();
  return (model, signal) => {
    const key = JSON.stringify([model.selection, model.maxTokens]);
    const at = options.now();
    let entry = entries.get(key);
    if (!entry || at - entry.at >= options.ttlMs) {
      const context = read(model, AbortSignal.timeout(options.timeoutMs))
        .catch(() => undefined)
        .then((found) => {
          if (found === undefined && entries.get(key) === current)
            entries.delete(key);
          return found;
        });
      const current = { at, context };
      entry = current;
      entries.set(key, entry);
    }
    if (signal.aborted) return Promise.resolve(undefined);
    return Promise.race([
      entry.context,
      new Promise<undefined>((resolve) =>
        signal.addEventListener('abort', () => resolve(undefined), {
          once: true,
        }),
      ),
    ]);
  };
}

export function withinCredit<Route extends RoutedModel>(
  read: RouteContext<Route> | undefined,
  access:
    | { welcome?: Pick<NonNullable<BuyerSessionAccess['welcome']>, 'required'> }
    | undefined,
): RouteContext<Route> | undefined {
  const welcome = access?.welcome;
  if (!read || !welcome) return read;
  return async (model, signal) => {
    const [limits, credit] = await Promise.all([
      read(model, signal),
      welcome.required().catch(() => false),
    ]);
    return limits && { ...limits, paidOnly: limits.paidOnly && !credit };
  };
}
// The buyer's /v1/models context reader: one cached read per route.
export function routeContextReader(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  now: () => number,
) {
  return cachedRouteContext(
    (model, signal) => routeContext(prepared, options, model, signal),
    {
      ttlMs: FREE_BUYER.modelContextCacheMs,
      timeoutMs: FREE_BUYER.modelContextMs,
      now,
    },
  );
}
