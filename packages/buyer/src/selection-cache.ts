// Per-buyer memory of work that does not change from one request to the next: each seller's verified
// catalog and presence while they stay current. Nothing here is trusted beyond what was verified when it
// was stored, and nothing is written to disk.
import type { KnownSeller } from '@gyblos/core/seller-selection';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';

import {
  createBrokenJsonSellers,
  type BrokenJsonSellers,
} from './broken-json-sellers';
import { BUYER_SELECTION } from './constants';
import {
  createLongAnswerRefusals,
  type LongAnswerRefusals,
} from './long-answer';
import { createOptionRefusals, type OptionRefusals } from './option-refusals';
import {
  createSellerBackoff,
  type SellerBackoffMemory,
} from './selection-backoff';
import type { StaticControlSeller } from './selection-config';
import { BUYER_SELECTION_REFRESH } from './selection-refresh-constants';
import { createSharedListings, type SharedListings } from './shared-listing';

export type { LongAnswerRefusals } from './long-answer';

export interface SnapshotCache {
  // The seller's verified snapshot and its signed catalog, while both records stay current for at least
  // the margin.
  get(
    seller: StaticControlSeller,
    now: number,
  ): { known: KnownSeller; catalog: SignedPublicV2 } | undefined;
  set(
    seller: StaticControlSeller,
    known: KnownSeller,
    catalog: SignedPublicV2,
  ): void;
  due(seller: StaticControlSeller, now: number): boolean;
  // A seller that failed or answered with a quote that no longer matches: verify it again next time.
  drop(nodeId: string): void;
  // A retiring native operation keeps its seller unavailable until actual settlement.
  retiring(nodeId: string): boolean;
  retire(nodeId: string, work: Promise<unknown>): void;
  settled(nodeId: string, signal: AbortSignal): Promise<boolean>;
}

const key = (seller: { nodeId: string; owner: string }) =>
  `${seller.nodeId}/${seller.owner}`;

const current = (known: KnownSeller, now: number) => {
  const until = now + BUYER_SELECTION.snapshotMarginMs;
  return (
    !!known.presence &&
    known.presence.expiresAt > until &&
    known.catalog.expiresAt > until
  );
};

export function createSnapshotCache(): SnapshotCache {
  const retiring = new Map<string, Promise<unknown>>();
  const entries = new Map<
    string,
    { known: KnownSeller; catalog: SignedPublicV2 }
  >();
  return {
    retiring: (nodeId) => retiring.has(nodeId),
    retire(nodeId, work) {
      const prior = retiring.get(nodeId);
      const settled = Promise.allSettled(prior ? [prior, work] : [work]);
      retiring.set(nodeId, settled);
      void settled.then(() => {
        if (retiring.get(nodeId) === settled) retiring.delete(nodeId);
      });
    },
    async settled(nodeId, signal) {
      for (
        let work = retiring.get(nodeId);
        work && !signal.aborted;
        work = retiring.get(nodeId)
      )
        await new Promise<void>((resolve) => {
          const done = () => {
            signal.removeEventListener('abort', done);
            resolve();
          };
          signal.addEventListener('abort', done, { once: true });
          void work.then(done);
        });
      return !signal.aborted && !retiring.has(nodeId);
    },
    get(seller, now) {
      // A withdrawal attached by discovery changes what selection must see: no cached answer for it.
      if (seller.withdrawal) return undefined;
      const entry = entries.get(key(seller));
      if (!entry) return undefined;
      if (!current(entry.known, now)) {
        entries.delete(key(seller));
        return undefined;
      }
      return entry;
    },
    set(seller, known, catalog) {
      if (seller.withdrawal || known.withdrawal) return;
      // Full: forget what expired (sellers that left discovery) first, and only then everything.
      if (entries.size >= BUYER_SELECTION.maxCachedSellers)
        for (const [name, entry] of entries)
          if (!current(entry.known, Date.now())) entries.delete(name);
      if (entries.size >= BUYER_SELECTION.maxCachedSellers) entries.clear();
      entries.set(key(seller), { known, catalog });
    },
    due(seller, now) {
      if (seller.withdrawal) return false;
      const entry = entries.get(key(seller));
      return (
        !entry || !current(entry.known, now + BUYER_SELECTION_REFRESH.leadMs)
      );
    },
    drop(nodeId) {
      for (const name of entries.keys())
        if (name.startsWith(`${nodeId}/`)) entries.delete(name);
    },
  };
}

// Work a free buyer remembers for its lifetime: the verified snapshots of its sellers, and how many times
// in a row each one failed (for longer cooldowns). Identity checks are
// not remembered: a revoked seller is refused on the very next request.
const REMEMBERED = new WeakMap<
  object,
  {
    snapshots: SnapshotCache;
    backoff: SellerBackoffMemory;
    longRefusals: LongAnswerRefusals;
    brokenJson: BrokenJsonSellers;
    optionRefusals: OptionRefusals;
    listings: SharedListings;
  }
>();
export function rememberedFor(owner: object) {
  let remembered = REMEMBERED.get(owner);
  if (!remembered) {
    const brokenJson = createBrokenJsonSellers();
    REMEMBERED.set(
      owner,
      (remembered = {
        snapshots: createSnapshotCache(),
        backoff: createSellerBackoff(),
        longRefusals: createLongAnswerRefusals(),
        brokenJson,
        optionRefusals: createOptionRefusals(brokenJson),
        listings: createSharedListings(),
      }),
    );
  }
  return remembered;
}
export function selectionMemory(
  owner: object,
  own: { snapshots?: SnapshotCache; optionRefusals?: OptionRefusals } = {},
) {
  const remembered = rememberedFor(owner);
  return {
    snapshots: own.snapshots ?? remembered.snapshots,
    longRefusals: remembered.longRefusals,
    optionRefusals: own.optionRefusals ?? remembered.optionRefusals,
  };
}
