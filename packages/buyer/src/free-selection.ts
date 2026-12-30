// Reuses verified discovery/selection for zero-price quotes without trusted-v1 authorization.
// The configured identity map remains the trust source, and replay metadata is checked before execution.
import type { Endpoint } from '@number0/iroh';

import type { DiscoveryFetch } from '@gyblos/discovery-http';
import type { createBuyerReceiptRuntime } from '@gyblos/node/receipts';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import { createFreeExecutionClient } from '@gyblos/transport-iroh/free-client';

import { patientWait } from './busy-wait';
import { indexCapture } from './confirmed-listing';
import { BUYER_SELECTION, FREE_BUYER_CODES } from './constants';
import { connectBuyerControl, connectFreeControl } from './control';
import { FreeBuyerError } from './free-chat';
import { routeContextReader } from './free-context';
import {
  createConversationKey,
  FreeSelectionFailure,
  type FreeBuyerDependencies,
  type FreeWinner,
} from './free-execution';
import {
  coolingUntil,
  recordFault,
  sellerFault,
  statsFor,
  stickySellers,
  unsavedStats,
} from './free-memory';
import { freeAdmission } from './free-parallel';
import {
  routedPolicy,
  withDiscovered,
  type SelectionRoute,
} from './free-route';
import {
  buyerIdentityVerification,
  requireBuyerIdentity,
  verifyBuyerIdentity,
} from './identity';
import type { KnownAnswers } from './known-sellers';
import { NO_REASONING } from './level-selection';
import { listingRenewal, type ListingRenewal } from './listing-renewal';
import { routedRequest, type RoutedModel } from './model-routes';
import { markUnlisted, withListedPrices } from './offer-race';
import type { QuestionNeeds } from './option-needs';
import type { OptionRefusals } from './option-refusals';
import { promoControl } from './promo-notice';
import { restingSellers } from './resting-sellers';
import type { SellerBackoffMemory } from './selection-backoff';
import { selectBusyAwareBuyerQuote } from './selection-busy';
import * as memory from './selection-cache';
import {
  BUYER_FAILOVER,
  type BuyerSelectionConfig,
  type StaticControlSeller,
} from './selection-config';
import {
  closeSelectionRefresh,
  selectionRefreshFor,
} from './selection-refresh';
import type { prepareBuyerSelection } from './selection-runtime';
import { mergeSelectionStats } from './selection-stats';
import { relayAllowed, sellerAddress } from './seller-address';
import type { SellerFailureReporter } from './seller-failures';
import { limitedSellers } from './seller-limit';
import { refusedDetail } from './slow-seller';

export function freeBuyerDependencies(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
): FreeBuyerDependencies {
  requireBuyerIdentity(prepared.config, prepared.identity);
  const admission = freeAdmission(options.parallel ?? 1);
  const sticky = stickySellers(BUYER_SELECTION.stickyConversations);
  const now = options.now ?? Date.now;
  const remembered = { ...memory.rememberedFor(prepared.stats), ...options };
  const policy = prepared.config;
  requireReasoningOff(policy);
  const sellers = new Map(
    policy.sellers.map((seller) => [seller.nodeId, seller]),
  );
  const address = (seller: StaticControlSeller) =>
    sellerAddress(seller, options.relayOnly);

  return {
    conversationKey: createConversationKey(),
    optionRefusals: remembered.optionRefusals,
    resendAfterSend: policy.failover !== BUYER_FAILOVER.NEVER,
    telemetry: freeTelemetry(options, policy, now),
    receiptNow: now,
    receipt: options.receipts
      ? async (winner, evidence, signal) => {
          const seller = winner.seller ?? sellers.get(winner.nodeId);
          if (seller)
            options.receipts!.exchange(address(seller), evidence, signal);
        }
      : undefined,
    renewal: (model) => listingRenewal(undefined, patientWait(policy, model)),
    enter: () => admission.enter(),
    done: (winner) => admission.done(winner.nodeId),
    select: (excluded, signal, needs) =>
      admission.select(
        excluded,
        signal,
        (skip) =>
          selectSticky(prepared, remembered, sticky, skip, signal, needs),
        needs?.hold,
      ),
    contextTokens: routeContextReader(prepared, remembered, now),
    async execute(winner, request, signal, onDelta, beforeExecute) {
      const seller = winner.seller ?? sellers.get(winner.nodeId);
      if (
        !seller ||
        !(await permitsWinner(prepared, winner, now())) ||
        !(await verifyBuyerIdentity(prepared.identity, seller, signal))
      )
        throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
      signal.throwIfAborted();
      const client = createFreeExecutionClient(
        options.endpoint,
        address(seller),
        seller,
        {
          now,
          relayOnly: options.relayOnly,
          relayAllowed,
          onDelta,
          beforeExecute,
        },
      );
      try {
        const result = await client.execute(request, signal);
        sticky.served(winner.nodeId);
        return remembered.brokenJson.note(winner.nodeId, request.input, result);
      } catch (error) {
        // The seller broke the execution (not this buyer's deadline or the client leaving): it counts.
        if (sellerFault(error) && !signal.aborted)
          await recordFault(
            statsFor(prepared, sellers, winner),
            sticky,
            winner.nodeId,
          );
        throw error;
      } finally {
        await client.settled();
      }
    },
  };
}

// The free engine serves reasoning off only.
function requireReasoningOff(policy: BuyerSelectionConfig) {
  if (
    policy.request.reasoning !== NO_REASONING.reasoning ||
    policy.request.lowestReasoning !== null
  )
    throw new FreeBuyerError(FREE_BUYER_CODES.CONFIG);
}
const freeTelemetry = (
  options: FreeSelectionOptions,
  policy: BuyerSelectionConfig,
  now: () => number,
) =>
  options.telemetry
    ? {
        sink: options.telemetry,
        buyerNodeId: options.endpoint.id().toString(),
        selection: policy.request.selection,
        now,
      }
    : undefined;
export { sellerFault, stickySellers } from './free-memory';
export type PreparedSelection = NonNullable<
  Awaited<ReturnType<typeof prepareBuyerSelection>>
>;
export interface FreeSelectionOptions {
  receipts?: ReturnType<typeof createBuyerReceiptRuntime>;
  telemetry?: TelemetrySink;
  onSellerFailure?: SellerFailureReporter;
  onPinnedBusy?: (nodeId: string) => never;
  channelWidth?(nodeId: string): Promise<number | undefined>;
  endpoint: Endpoint;
  buyer: string;
  relayOnly: boolean;
  promoCode?: string;
  now?: () => number;
  fetch?: DiscoveryFetch;
  // Free requests that may run side by side, each on its own seller; 1 when absent.
  parallel?: number;
  // Seller snapshots remembered across requests; the free buyer keeps one for its lifetime.
  snapshots?: memory.SnapshotCache;
  optionRefusals?: OptionRefusals;
  // Repeated failures of each seller, for longer cooldowns; the free buyer keeps one for its lifetime.
  backoff?: SellerBackoffMemory;
  renewal?: ListingRenewal;
  known?: KnownAnswers;
}
export { restoredSellerAddress, sellerAddress } from './seller-address';
export { relayAllowed } from './seller-address';
export async function permitsWinner(
  prepared: PreparedSelection,
  winner: Pick<FreeWinner, 'nodeId' | 'quote'>,
  now: number,
) {
  return (
    !prepared.discovery ||
    prepared.discovery.permits(
      winner.quote.offer.owner,
      winner.nodeId,
      winner.quote.offer.catalogDigest,
      now,
    )
  );
}
export async function admitsWinner(
  prepared: PreparedSelection,
  winner: Pick<FreeWinner, 'nodeId' | 'quote'>,
  now: number,
) {
  return (
    !prepared.discovery ||
    prepared.discovery.admits(winner.quote.offer.owner, winner.nodeId, now)
  );
}
// Quotes ask for the tools and the input size the request needs; when every seller asked refused for
// those reasons alone, the buyer says so plainly (refusedDetail).
async function selectFreeWinner(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  {
    tools,
    inputTokens,
    optionNeeds,
    optionRefusals,
    model,
    previousSeller,
    warmSeller,
    renewal,
  }: QuestionNeeds & {
    optionRefusals?: OptionRefusals;
    model?: RoutedModel;
    previousSeller?: string;
    warmSeller?: string;
    renewal?: ListingRenewal;
  } = {},
) {
  // The last refusal of each seller asked.
  const refused = new Map<string, string>();
  const watched: FreeSelectionOptions = {
    ...options,
    ...(renewal ? { renewal } : {}),
    ...(optionRefusals && { optionRefusals }),
    ...(prepared.config.promoCode === undefined
      ? {}
      : { promoCode: prepared.config.promoCode }),
    onSellerFailure: (failure) => {
      refused.set(failure.nodeId, failure.code);
      options.onSellerFailure?.(failure);
    },
  };
  try {
    return await selectWinner(
      prepared,
      watched,
      excluded,
      signal,
      {
        ...routedRequest(prepared.config.request, model),
        ...NO_REASONING,
        maxAtomic: '0',
        priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
        ...(tools ? { tools } : {}),
        ...(inputTokens ? { inputTokens } : {}),
        ...(optionNeeds && { optionNeeds }),
      },
      {
        open: true,
        ...(previousSeller ? { previousSeller } : {}),
        ...(warmSeller ? { warmSeller } : {}),
      },
    );
  } catch (error) {
    const detail = refusedDetail(refused);
    if (detail && error instanceof FreeSelectionFailure && !error.retryAt)
      throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE, null, detail);
    throw error;
  }
}
// One verified winner among the configured or discovered sellers not excluded, quoted for `request`.
export async function selectWinner(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  request: BuyerSelectionConfig['request'],
  route?: SelectionRoute,
): Promise<FreeWinner> {
  const now = options.now ?? Date.now;
  const policy = prepared.config;
  const { mark, control } = promoControl(options, prepared);
  const verification = buyerIdentityVerification(prepared.identity);
  const base = routedPolicy(policy, excluded, request, route);
  const indexed = indexCapture();
  const config = await withDiscovered(
    prepared,
    base,
    {
      fetch: options.fetch ?? globalThis.fetch,
      now,
      signal,
      ...verification,
      ...indexed,
    },
    route?.open ? excluded : undefined,
    options,
  );
  const unsaved = unsavedStats(prepared);
  const before = new Map([...prepared.stats.rows, ...unsaved]);
  const stats = new Map(before);
  const backoff = options.backoff?.fork();
  const remembered = memory.selectionMemory(prepared.stats, options);
  const rests = restingSellers(unsaved, options.renewal?.rest);
  const watch = options.renewal?.wait.watching(options.onSellerFailure);
  const limits = limitedSellers(rests.watching(watch ?? options), now, options);
  const result = await selectBusyAwareBuyerQuote(
    rests.choosing(config, stats, route, remembered.snapshots, now()),
    {
      buyer: options.buyer,
      ...verification,
      refresh: selectionRefreshFor(options.endpoint),
      now,
      stats,
      observeVerified: prepared.discovery
        ? (seller) =>
            prepared.discovery!.observe(seller, {
              allowOwnerChange: Boolean(prepared.identity),
            })
        : undefined,
      connect: (seller) => connectFreeControl(seller, control, now),
      ...remembered,
      ...(backoff ? { backoff: backoff.backoff } : {}),
      onSellerFailure: limits.onSellerFailure,
      onPinnedBusy: options.onPinnedBusy,
    },
    signal,
  );
  signal.throwIfAborted();
  backoff?.commit();
  rests.chosen(stats);
  const retryAt = coolingUntil(config.sellers, stats, now());
  if (!result.ok) watch?.unserved(stats, before);
  // Only the rows this selection changed: an execution or another selection may have recorded others
  // meanwhile, and a whole rewrite would erase them.
  const configured = new Set(policy.sellers.map((seller) => seller.nodeId));
  const live = new Map([...prepared.stats.rows, ...unsaved]);
  mergeSelectionStats(live, before, stats);
  for (const [nodeId, row] of live)
    (configured.has(nodeId) ? prepared.stats.rows : unsaved).set(nodeId, row);
  await prepared.stats.save();
  if (!result.ok) throw limits.refused(result, retryAt, config, verification);
  const found = configured.has(result.winner.candidate.nodeId)
    ? undefined
    : config.sellers.find(
        (seller) => seller.nodeId === result.winner.candidate.nodeId,
      );
  const winner = indexed.winner(result.winner, found);
  if (!(await permitsWinner(prepared, winner, now())))
    throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
  return mark(withListedPrices(markUnlisted(config, winner), result.winner));
}

// A winner for the request, preferring the seller that served its conversation before.
async function selectSticky(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  sticky: ReturnType<typeof stickySellers>,
  skip: ReadonlySet<string>,
  signal: AbortSignal,
  needs: Parameters<FreeBuyerDependencies['select']>[2],
) {
  const key = needs?.conversation;
  const winner = await selectFreeWinner(prepared, options, skip, signal, {
    ...needs,
    previousSeller: key ? sticky.get(key) : undefined,
    warmSeller: key ? sticky.warm(key) : undefined,
  });
  if (key) sticky.chose(key, winner.nodeId);
  return winner;
}

export async function closeBuyerEndpoint(endpoint: { close(): Promise<void> }) {
  try {
    await closeSelectionRefresh(endpoint);
  } finally {
    await endpoint.close();
  }
}
