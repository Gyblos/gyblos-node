// Selects a seller from verified snapshots and signed quotes.
import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import type {
  KnownSeller,
  SellerSelectionResult,
} from '@gyblos/core/seller-selection';
import { CONTROL_CODES, PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import type {
  ModelSelection,
  PublicCatalogV2,
  SignedPublicV2,
} from '@gyblos/protocol/control-types';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';

import {
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
  SELLER_FAILURES,
  type SellerFailurePhase,
} from './constants';
import type { createBuyerControlClient } from './control';
import { pastOlderSellers, readingSellers } from './long-answer';
import type { WinningQuote } from './offer-race';
import type { OptionRefusals } from './option-refusals';
import { optionRounds, type OptionRounds } from './option-selection';
import { selectionBackoff, type SellerBackoff } from './selection-backoff';
import type { LongAnswerRefusals, SnapshotCache } from './selection-cache';
import { channelWait } from './selection-channel-wait';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
  type StaticControlSeller,
} from './selection-config';
import { raceCandidates } from './selection-quotes';
import { refreshWork, type SelectionRefresh } from './selection-refresh';
import { refreshSnapshots, verifiedSeller } from './selection-snapshots';
import type { LocalSellerStats } from './selection-stats';
import {
  reportSellerFailure,
  type SellerFailureCode,
  type SellerFailureReporter,
} from './seller-failures';

export { verifiedSeller };
export type BuyerControlClient = Pick<
  ReturnType<typeof createBuyerControlClient>,
  'getCatalog' | 'getPresence' | 'requestOffer' | 'close'
> &
  Partial<Pick<ReturnType<typeof createBuyerControlClient>, 'useCatalog'>>;
export type SelectionDecision =
  | { ok: true; winner: WinningQuote }
  | {
      ok: false;
      code: typeof BUYER_SELECTION_CODES.NO_OFFER;
      detail?: string;
    }
  | (Exclude<SellerSelectionResult, { ok: true }> & { pinned?: KnownSeller });
type SelectedSellers =
  | Extract<SellerSelectionResult, { ok: true }>
  | Exclude<SelectionDecision, { ok: true }>;
export interface VerifiedSelectionDependencies {
  connect: (seller: StaticControlSeller) => Promise<BuyerControlClient>;
  buyer: string;
  stats: Map<string, LocalSellerStats>;
  now?: () => number;
  random?: () => number;
  windowMs?: number;
  snapshotMs?: number;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  verifyIdentity?: (
    seller: StaticControlSeller,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  observeVerified?: (seller: KnownSeller) => Promise<boolean>;
  refreshIdentity?: (
    seller: StaticControlSeller,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  refresh?: SelectionRefresh;
  // Snapshots kept from earlier requests (selection-cache.ts); absent, every request asks every seller.
  snapshots?: SnapshotCache;
  longRefusals?: LongAnswerRefusals;
  optionRefusals?: OptionRefusals;
  // Longer cooldowns for sellers failing again and again (selection-backoff.ts); absent, always 30 s.
  backoff?: SellerBackoff;
  // Told why each seller dropped out; it never affects which seller wins.
  onSellerFailure?: SellerFailureReporter;
}
// A seller that refused a quote for a remembered catalog is not counted as failing: its snapshot is
// dropped and, when no other seller won, the selection runs once more with fresh snapshots.
export async function selectVerifiedBuyerQuote(
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  signal?: AbortSignal,
): Promise<SelectionDecision> {
  const pending = selectionBackoff(
    dependencies.backoff,
    config,
    dependencies.stats,
    dependencies.onSellerFailure,
    signal,
  );
  const stale = new Set<string>();
  const observed = {
    ...dependencies,
    backoff: pending.backoff,
    onSellerFailure: pending.onSellerFailure,
  };
  const wait = channelWait(config, observed, stale);
  const active = { ...observed, onSellerFailure: wait.onSellerFailure };
  let alternativeNodeId: string | undefined;
  // One caller owns both catalog attempts and work retired before deferred failure reports.
  const settling: Promise<unknown>[] = [];
  const finish = await dependencies.refresh?.begin(config.pinnedNodeId, signal);
  try {
    const renewing = new Set<string>();
    const renewed = new Set<string>();
    const once = async (own = config, limit = {}) => {
      const rounds = optionRounds(own, dependencies);
      const attempt = { ...active, ...limit, renewing, renewed, rounds };
      for (;;) {
        const result = await selectOnce(own, attempt, stale, settling, signal);
        if (result.ok || signal?.aborted || !rounds.again()) return result;
      }
    };
    const pause =
      dependencies.pause ??
      ((ms: number, cancel?: AbortSignal) =>
        delay(ms, undefined, { signal: cancel }));
    let result = await pastOlderSellers(config, await once(), once, signal);
    if (!result.ok && stale.size && !renewing.size && !signal?.aborted)
      result = await once();
    for (const waitMs of BUYER_SELECTION.renewalWaitsMs) {
      if (result.ok || !renewing.size || signal?.aborted) break;
      await pause(waitMs, signal);
      if (signal?.aborted) break;
      for (const nodeId of renewing) renewed.add(nodeId);
      renewing.clear();
      result = await once();
    }
    result = await wait.settle(
      result,
      (own, snapshotMs) => once(own, { snapshotMs }),
      pause,
      signal,
    );
    if (result.ok) {
      alternativeNodeId = result.winner.candidate.nodeId;
      keepWarm(config, dependencies, alternativeNodeId);
    }
    return result;
  } finally {
    finish?.();
    pending.finish(alternativeNodeId);
    // A failure reporter can synchronously cancel after the last attempt already closed its clients.
    if (signal?.aborted) await Promise.allSettled(settling);
  }
}
function keepWarm(
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  nodeId: string,
) {
  const seller = config.sellers.find((known) => known.nodeId === nodeId);
  if (seller)
    dependencies.refresh?.used(seller, refreshWork(seller, dependencies));
}
type RenewalDependencies = VerifiedSelectionDependencies & {
  renewing?: Set<string>;
  renewed?: ReadonlySet<string>;
  rounds: OptionRounds;
};
async function selectOnce(
  config: BuyerSelectionConfig,
  dependencies: RenewalDependencies,
  stale: Set<string>,
  settling: Promise<unknown>[],
  signal?: AbortSignal,
): Promise<SelectionDecision> {
  if (config.identity && !dependencies.verifyIdentity)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY);
  const now = dependencies.now ?? Date.now;
  const deadline = AbortSignal.any([
    AbortSignal.timeout(dependencies.snapshotMs ?? BUYER_SELECTION.snapshotMs),
    ...(signal ? [signal] : []),
  ]);
  const clients = new Map<string, BuyerControlClient>();
  try {
    const recalled = new Map<string, SignedPublicV2>();
    const sellers = readingSellers(config, dependencies.longRefusals, now());
    if (!sellers) return { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER };
    const snapshots = await refreshSnapshots(
      { ...config, sellers },
      dependencies,
      clients,
      recalled,
      now,
      deadline,
      settling,
      signal,
    );
    if (signal?.aborted)
      return { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER };
    holdRenewing(snapshots, config, dependencies);
    const selected = chooseSellers(
      config,
      snapshots,
      dependencies,
      recalled,
      stale,
    );
    if (!selected.ok) return selected;
    const winner = await raceCandidates(
      selected.candidates,
      { clients, stale, recalled, settling, dials: new Map() },
      config,
      dependencies,
      now,
      signal,
    );
    if (!winner) return { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER };
    const drop = (phase: SellerFailurePhase, code: SellerFailureCode) =>
      dropWinner(dependencies, winner, phase, code, signal);
    if (!offerCurrent(winner, now))
      return drop(SELLER_FAILURE_PHASES.QUOTE, CONTROL_CODES.EXPIRED);
    const seller = config.sellers.find(
      (item) =>
        item.nodeId === winner.candidate.nodeId &&
        item.owner === winner.candidate.owner,
    );
    if (
      !seller ||
      (dependencies.verifyIdentity &&
        !(await dependencies.verifyIdentity(seller, signal)))
    )
      return drop(SELLER_FAILURE_PHASES.IDENTITY, SELLER_FAILURES.IDENTITY);
    if (signal?.aborted)
      return { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER };
    if (!offerCurrent(winner, now))
      return drop(SELLER_FAILURE_PHASES.QUOTE, CONTROL_CODES.EXPIRED);
    return { ok: true, winner };
  } finally {
    await Promise.allSettled(
      [...clients.values()].map((client) => client.close()),
    );
    // Cancellation retains ownership of every native operation this selection started, including
    // connections retired before the caller cancelled. Admission stays held until they settle.
    if (signal?.aborted) await Promise.allSettled(settling);
  }
}
function chooseSellers(
  config: BuyerSelectionConfig,
  snapshots: readonly (KnownSeller | undefined)[],
  dependencies: RenewalDependencies,
  recalled: Map<string, SignedPublicV2>,
  stale: Set<string>,
): SelectedSellers {
  const selected = dependencies.rounds.choose(
    snapshots.filter((item) => item !== undefined),
  );
  if (!selected.ok && selected.code !== BUYER_SELECTION_CODES.NO_OFFER)
    return unselected(
      selected,
      recalled,
      dependencies,
      stale,
      config,
      snapshots,
    );
  return selected;
}
function unselected(
  selected: Exclude<SellerSelectionResult, { ok: true }>,
  recalled: Map<string, SignedPublicV2>,
  dependencies: VerifiedSelectionDependencies,
  stale: Set<string>,
  config: BuyerSelectionConfig,
  snapshots: readonly (KnownSeller | undefined)[],
): Exclude<SelectionDecision, { ok: true }> {
  const selection = config.request.selection;
  if (selected.code === SELLER_SELECTION_CODES.PINNED_REJECTED) {
    const pinned = config.pinnedNodeId;
    const signed = pinned ? recalled.get(pinned) : undefined;
    if (pinned && signed && !listsModel(signed, selection)) {
      dependencies.snapshots?.drop(pinned);
      stale.add(pinned);
    }
    const seen = snapshots.find((item) => item?.catalog.nodeId === pinned);
    return seen ? { ...selected, pinned: seen } : selected;
  }
  if (selected.code !== SELLER_SELECTION_CODES.NO_CANDIDATES) return selected;
  for (const [nodeId, signed] of recalled)
    if (!listsModel(signed, selection)) {
      dependencies.snapshots?.drop(nodeId);
      stale.add(nodeId);
    }
  return selected;
}
function holdRenewing(
  snapshots: readonly (KnownSeller | undefined)[],
  config: BuyerSelectionConfig,
  { renewed, renewing, snapshots: cache }: RenewalDependencies,
) {
  for (const known of snapshots) {
    if (!known) continue;
    const nodeId = known.catalog.nodeId;
    if (
      !renewed?.has(nodeId) ||
      catalogLists(known.catalog, config.request.selection)
    )
      continue;
    renewing?.add(nodeId);
    cache?.drop(nodeId);
  }
}
function listsModel(signed: SignedPublicV2, selection: ModelSelection) {
  const record = signed.record;
  if (record.kind !== PUBLIC_RECORD_KINDS.CATALOG) return true;
  return catalogLists(record, selection);
}
function catalogLists(record: PublicCatalogV2, selection: ModelSelection) {
  return record.models.some(
    (item) =>
      supportsBaseProfile(item) &&
      item.modelId === selection.modelId &&
      item.variant === selection.variant &&
      item.quantization === selection.quantization,
  );
}

// Every configured seller's verified catalog and presence for `config`, without asking any for a quote
// (cached snapshots are reused); the clients opened are closed before returning.
export async function verifiedSnapshots(
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  signal: AbortSignal,
) {
  if (config.identity && !dependencies.verifyIdentity)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY);
  const now = dependencies.now ?? Date.now;
  const deadline = AbortSignal.any([
    AbortSignal.timeout(dependencies.snapshotMs ?? BUYER_SELECTION.snapshotMs),
    signal,
  ]);
  const clients = new Map<string, BuyerControlClient>();
  const settling: Promise<unknown>[] = [];
  try {
    const snapshots = await refreshSnapshots(
      config,
      dependencies,
      clients,
      new Map(),
      now,
      deadline,
      settling,
      signal,
    );
    return snapshots.filter((item) => item !== undefined);
  } finally {
    await Promise.allSettled(
      [...clients.values()].map((client) => client.close()),
    );
    if (signal.aborted) await Promise.allSettled(settling);
  }
}

// The winner can still drop out after the race; it is reported like any other seller unless the
// caller cancelled.
function dropWinner(
  dependencies: VerifiedSelectionDependencies,
  winner: WinningQuote,
  phase: SellerFailurePhase,
  code: SellerFailureCode,
  signal?: AbortSignal,
): SelectionDecision {
  if (!signal?.aborted)
    reportSellerFailure(dependencies.onSellerFailure, {
      nodeId: winner.candidate.nodeId,
      phase,
      code,
    });
  return { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER };
}

function offerCurrent(winner: WinningQuote, now: () => number) {
  try {
    validateOfferV2Time(winner.quote.offer, now());
    return true;
  } catch {
    return false;
  }
}
