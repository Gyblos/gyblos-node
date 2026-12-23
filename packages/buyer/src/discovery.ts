// Collects bounded HTTP discovery hints for operator-configured identities and, under open discovery,
// registry-verified sellers found only in the index, persisting replay checks.
// Only candidate IDs survive: fresh signed Iroh verification still precedes selection and quotes.
import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_BADGES } from '@gyblos/core/constants';
import {
  servesRequest,
  type KnownSeller,
  type SellerRequest,
} from '@gyblos/core/seller-selection';
import {
  fetchSellers,
  supersedes,
  type DiscoveredSeller,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { verifyPublicV2 } from '@gyblos/protocol/public-v2';

import {
  BUYER_DISCOVERY,
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
} from './constants';
import type { BuyerDiscoveryConfig } from './discovery-config';
import { verifyOpen, type OpenOptions, type OpenRun } from './discovery-open';
import { readIndexPages } from './discovery-pages';
import type { BuyerDiscoveryState } from './discovery-storage';
import { keepKnown, missesKnown, type KnownAnswers } from './known-sellers';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
  type StaticControlSeller,
} from './selection-config';

async function rememberedEntry(
  entry: DiscoveredSeller,
  trusted: StaticControlSeller,
  now: number,
) {
  const withdrawal = trusted.withdrawal
    ? await verifyPublicV2(trusted.withdrawal, {
        owner: trusted.owner,
        nodeId: trusted.nodeId,
        now,
        catalog: entry.catalog,
      })
    : null;
  if (withdrawal && withdrawal.kind !== PUBLIC_RECORD_KINDS.WITHDRAWAL)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  return {
    ...entry,
    withdrawal,
    badge: SELLER_BADGES.DECLARED_USAGE,
    openChannel: false,
  };
}
async function rememberVerified(
  remembered: KnownSeller[],
  entry: DiscoveredSeller,
  trusted: StaticControlSeller,
  options: DiscoverOptions,
) {
  try {
    const known = await rememberedEntry(
      entry,
      trusted,
      (options.now ?? Date.now)(),
    );
    remembered.push(known);
    options.verified?.(known);
  } catch (error) {
    if (!(error instanceof ControlError)) throw error;
  }
}
async function rememberListed(
  remembered: KnownSeller[],
  seller: StaticControlSeller,
  listed: DiscoveredSeller[],
  options: DiscoverOptions,
) {
  for (const entry of listed)
    if (seller.owner === entry.catalog.owner)
      await rememberVerified(remembered, entry, seller, options);
}
interface OpenMemory {
  refused: Map<string, number>;
}
const OPEN_MEMORY = new WeakMap<object, OpenMemory>();
function openMemory(state: object) {
  let memory = OPEN_MEMORY.get(state);
  if (!memory) OPEN_MEMORY.set(state, (memory = { refused: new Map() }));
  return memory;
}

// `openRelay`: the relay a seller found only in the index is dialed through (open discovery), passed by
// the caller so this module never loads the transport; absent, open discovery adds nobody. `excluded`:
// NodeIds this request already tried, never brought back from the index.
export interface DiscoverOptions extends OpenOptions {
  fetch: DiscoveryFetch;
  now?: () => number;
  signal?: AbortSignal;
  timeoutMs?: number;
  // A value in [0, 1): the order sellers found only in the index are looked up in. Defaults to crypto.
  random?: () => number;
  verified?: (seller: KnownSeller) => void;
  indexRead?: (complete: boolean) => void;
  unlisted?: () => void;
  known?: KnownAnswers;
  pageSize?: number;
}

// Every page of the index's sellers of this request's model, up to the configured page bound.
async function readAllPages(
  config: BuyerSelectionConfig & { discovery: BuyerDiscoveryConfig },
  options: DiscoverOptions,
  now: () => number,
  signal: AbortSignal,
  visit: (entries: DiscoveredSeller[]) => Promise<void>,
) {
  const read = async (cursor: string | undefined) => {
    signal.throwIfAborted();
    // Keep equal-sequence entries visible for digest comparison: a fork across pages reaches the store
    // through every remembered entry of a trusted seller (within one page the client keeps one entry per
    // NodeId). The persistent store enforces
    // the high-water mark and retains live candidate IDs when the index repeats a held presence.
    return fetchSellers({
      baseUrl: config.discovery.baseUrl,
      model: config.request.selection.modelId,
      fetch: options.fetch,
      now,
      signal,
      timeoutMs: options.timeoutMs ?? BUYER_DISCOVERY.timeoutMs,
      limit: options.pageSize ?? BUYER_DISCOVERY.pageSize,
      cursor,
    });
  };
  const coverage = await readIndexPages(
    read,
    config.discovery.maxPages,
    options.random ?? cryptoRandom,
    visit,
  );
  options.indexRead?.(coverage.complete);
  return coverage.complete;
}

// A NodeId the index lists: its newest entry, and every entry in index order. Once its identity is
// confirmed, every entry under that owner is remembered, so a same-sequence fork across pages is caught.
interface Listing {
  newest: DiscoveredSeller;
  entries: DiscoveredSeller[];
}
// The sellers found only in the index whose newest entry could serve this request (every hard filter),
// one place per NodeId: `preferred` first (the conversation's previous and warm sellers), then the rest in
// a random order, so which of them get the bounded identity lookups never depends on the index's order or
// on how often it lists one.
function drawOpen(
  entries: DiscoveredSeller[],
  request: SellerRequest,
  now: number,
  random: () => number,
  preferred: ReadonlySet<string>,
) {
  const listings = new Map<string, Listing>();
  for (const entry of entries) {
    const held = listings.get(entry.catalog.nodeId);
    if (!held)
      listings.set(entry.catalog.nodeId, { newest: entry, entries: [entry] });
    else {
      held.entries.push(entry);
      if (supersedes(entry, held.newest)) held.newest = entry;
    }
  }
  const drawn = [...listings.values()].filter(({ newest }) =>
    servesRequest(
      request,
      {
        ...newest,
        badge: SELLER_BADGES.DECLARED_USAGE,
        openChannel: false,
      },
      now,
    ),
  );
  for (let index = drawn.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [drawn[index], drawn[other]] = [drawn[other]!, drawn[index]!];
  }
  const first = ({ newest }: Listing) => preferred.has(newest.catalog.nodeId);
  return [
    ...drawn.filter(first),
    ...drawn.filter((listing) => !first(listing)),
  ];
}
// The sellers this conversation reached before: the previous one and the one still holding it warm.
const conversationSellers = (config: BuyerSelectionConfig) =>
  new Set(
    [config.previousSeller, config.warmSeller].filter(
      (nodeId) => nodeId !== undefined,
    ),
  );
const cryptoRandom = () =>
  randomInt(BUYER_SELECTION.randomRange) / BUYER_SELECTION.randomRange;
async function verifiedConfiguredSellers(
  config: BuyerSelectionConfig,
  options: DiscoverOptions,
  signal: AbortSignal,
) {
  if (config.identity && !options.verifyIdentity)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY);
  const verifyBatch =
    options.verifyIdentities ??
    (async (
      sellers: readonly StaticControlSeller[],
      batchSignal?: AbortSignal,
    ) => {
      const trusted: boolean[] = [];
      for (const seller of sellers) {
        batchSignal?.throwIfAborted();
        trusted.push(
          !options.verifyIdentity ||
            (await options.verifyIdentity(seller, batchSignal)),
        );
        batchSignal?.throwIfAborted();
      }
      return trusted;
    });
  const trusted = await verifyBatch(config.sellers, signal);
  const accepted = [];
  for (const [index, seller] of config.sellers.entries())
    if (trusted[index] === true) accepted.push(seller);
  return accepted;
}
function awaitsListing(
  config: BuyerSelectionConfig,
  options: OpenOptions,
  accepted: readonly StaticControlSeller[],
  listed: ReadonlySet<string>,
) {
  const pinned = config.pinnedNodeId;
  const missing = ({ nodeId }: Pick<StaticControlSeller, 'nodeId'>) =>
    !listed.has(nodeId);
  if (!pinned && accepted.some(missing)) return true;
  if (!pinned)
    return Boolean(config.discovery?.open && options.openRelay && !listed.size);
  return (
    !listed.has(pinned) &&
    (config.sellers.some(({ nodeId }) => nodeId === pinned)
      ? accepted.some(({ nodeId }) => nodeId === pinned)
      : options.openRelay !== undefined && !options.excluded?.has(pinned))
  );
}

type IndexRead = (options: DiscoverOptions) => Promise<boolean>;
async function readListed(
  config: BuyerSelectionConfig,
  options: DiscoverOptions,
  listed: ReadonlySet<string>,
  read: IndexRead,
  signal: AbortSignal,
) {
  const complete = await read(options);
  if (
    options.pageSize === undefined &&
    (await missesKnown(config, options, listed))
  ) {
    await delay(BUYER_DISCOVERY.renewalWaitMs, undefined, { signal });
    await read({
      ...options,
      indexRead: undefined,
      pageSize: BUYER_DISCOVERY.rereadPageSize,
      timeoutMs: BUYER_DISCOVERY.rereadTimeoutMs,
    }).catch(() => signal.throwIfAborted());
  }
  return complete;
}

export async function discoverBuyerSellers(
  config: BuyerSelectionConfig & { discovery: BuyerDiscoveryConfig },
  state: BuyerDiscoveryState,
  options: DiscoverOptions,
): Promise<BuyerSelectionConfig> {
  const now = options.now ?? Date.now;
  const signal = AbortSignal.any([
    AbortSignal.timeout(options.timeoutMs ?? BUYER_DISCOVERY.timeoutMs),
    ...(options.signal ? [options.signal] : []),
  ]);
  const accepted = await verifiedConfiguredSellers(config, options, signal);
  const identities = new Map(accepted.map((seller) => [seller.nodeId, seller]));
  // Sellers known only from the index (open discovery), each with a verified registered identity.
  const run: OpenRun = {
    discovered: new Map(),
    memory: openMemory(state),
    lookups: 0,
    kept: new Set(),
    now: now(),
  };
  const remembered: KnownSeller[] = [];
  const flush = async () => {
    if (!remembered.length) return;
    await state.observeMany(remembered.splice(0), {
      allowOwnerChange: Boolean(config.identity),
    });
  };
  // Index entries of configured sellers first, then the open ones, drawn. A configured seller whose
  // identity check failed is never looked up again as an open one under the index's owner.
  const configured = new Set(config.sellers.map((seller) => seller.nodeId));
  const open: DiscoveredSeller[] = [];
  const listed = new Set<string>();
  const visit = async (entries: DiscoveredSeller[]) => {
    for (const entry of entries) {
      listed.add(entry.catalog.nodeId);
      if (
        config.discovery?.paidAuto &&
        config.pinnedNodeId &&
        entry.catalog.nodeId !== config.pinnedNodeId
      )
        continue;
      const trusted = identities.get(entry.catalog.nodeId);
      if (!trusted) {
        if (!configured.has(entry.catalog.nodeId)) open.push(entry);
      } else if (trusted.owner === entry.catalog.owner)
        await rememberVerified(remembered, entry, trusted, options);
    }
    signal.throwIfAborted();
  };
  try {
    const read: IndexRead = (from) =>
      readAllPages(config, from, now, signal, visit);
    const complete = await readListed(config, options, listed, read, signal);
    if (complete && awaitsListing(config, options, accepted, listed))
      options.unlisted?.();
    await keepKnown(config, options, accepted, listed, run, signal);
    const drawn =
      config.discovery.open && options.openRelay
        ? drawOpen(
            open,
            config.request,
            now(),
            options.random ?? cryptoRandom,
            conversationSellers(config),
          )
        : [];
    // A seller the index lists but this buyer never configured, admitted only under open discovery,
    // only when its NodeId is registered to the catalog's owner, only
    // while the candidate list has room (the configured sellers come first), never one this request
    // excluded, and within the lookup and process bounds. It is dialed through the configured relay, never an
    // index address.
    await verifyOpen(drawn, config, options, run, signal, (seller, listed) =>
      rememberListed(remembered, seller, listed, options),
    );
  } catch (error) {
    await flush().catch(() => {});
    throw error;
  }
  await flush();
  signal.throwIfAborted();
  return eligibleConfig(
    config,
    state,
    [...accepted, ...run.discovered.values()],
    now(),
    run.kept,
  );
}

// The configured and discovered sellers whose remembered catalog and presence are still eligible.
function eligibleConfig(
  config: BuyerSelectionConfig,
  state: BuyerDiscoveryState,
  candidates: StaticControlSeller[],
  now: number,
  kept: ReadonlySet<string>,
): BuyerSelectionConfig {
  const current = new Set(
    state.eligible(candidates, now).map((seller) => seller.nodeId),
  );
  const eligible = new Set([...kept, ...current]);
  const configured = new Set(config.sellers.map((seller) => seller.nodeId));
  const unlisted = new Set(
    [...kept].filter(
      (nodeId) => !configured.has(nodeId) || !current.has(nodeId),
    ),
  );
  return {
    ...config,
    ...(unlisted.size ? { unlisted } : {}),
    sellers: [
      ...config.sellers,
      ...candidates.filter((seller) => !configured.has(seller.nodeId)),
    ].filter((seller) => eligible.has(seller.nodeId)),
  };
}
