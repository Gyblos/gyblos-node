import { BUYER_TRANSPORT } from '@gyblos/config/network';
import type { DiscoveredSeller } from '@gyblos/discovery-http';

import { BUYER_DISCOVERY, BUYER_SELECTION } from './constants';
import type { BuyerDiscoveryConfig } from './discovery-config';
import type {
  BuyerSelectionConfig,
  StaticControlSeller,
} from './selection-config';

export interface OpenOptions {
  verifyIdentity?: (
    seller: StaticControlSeller,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  verifyIdentities?: (
    sellers: readonly StaticControlSeller[],
    signal?: AbortSignal,
    onDecision?: (accepted: boolean) => Promise<void>,
  ) => Promise<boolean[]>;
  unanswered?: ReadonlySet<string>;
  openRelay?: string;
  allowOpen?: boolean;
  excluded?: ReadonlySet<string>;
}
export function canDiscoverOpen(
  discovery: BuyerDiscoveryConfig | undefined,
  options: OpenOptions,
) {
  return !!(
    discovery?.open &&
    options.allowOpen !== false &&
    (options.openRelay ||
      discovery.transport === BUYER_TRANSPORT.HTTPS ||
      discovery.transport === BUYER_TRANSPORT.AUTO)
  );
}
export interface OpenRun {
  discovered: Map<string, StaticControlSeller>;
  memory: { refused: Map<string, number> };
  lookups: number;
  kept: Set<string>;
  hidden?: Set<string>;
  now: number;
}

export async function verifyOpen(
  drawn: readonly { newest: DiscoveredSeller; entries: DiscoveredSeller[] }[],
  config: BuyerSelectionConfig & { discovery: BuyerDiscoveryConfig },
  options: OpenOptions,
  run: OpenRun,
  signal: AbortSignal,
  remember: (
    seller: StaticControlSeller,
    entries: DiscoveredSeller[],
  ) => Promise<void>,
) {
  const { verifyIdentity, verifyIdentities, openRelay } = options;
  if (
    !canDiscoverOpen(config.discovery, options) ||
    !config.identity ||
    !verifyIdentity
  )
    return;
  const width = verifyIdentities ? BUYER_DISCOVERY.openLookupConcurrency : 1;
  let cursor = 0;
  while (cursor < drawn.length) {
    const room = Math.min(
      width,
      BUYER_SELECTION.maxSellers - config.sellers.length - run.discovered.size,
      BUYER_DISCOVERY.openLookups - run.lookups,
    );
    if (room <= 0) return;
    const batch: {
      seller: StaticControlSeller;
      entries: DiscoveredSeller[];
    }[] = [];
    while (cursor < drawn.length && batch.length < room) {
      const { newest, entries } = drawn[cursor++]!;
      const { nodeId, owner } = newest.catalog;
      if (
        options.excluded?.has(nodeId) ||
        (run.memory.refused.get(`${nodeId} ${owner}`) ?? 0) > run.now
      )
        continue;
      const seller = {
        owner,
        nodeId,
        relayUrl:
          config.discovery.transport === BUYER_TRANSPORT.HTTPS
            ? null
            : (openRelay ?? null),
        directAddresses: [],
      };
      batch.push({ seller, entries });
    }
    if (!batch.length) return;
    run.lookups += batch.length;
    let decided = 0;
    const decide = async (accepted: boolean) => {
      const { seller, entries } = batch[decided++]!;
      if (accepted) {
        run.discovered.set(seller.nodeId, seller);
        await remember(seller, entries);
        return;
      }
      if (options.unanswered?.has(seller.nodeId)) return;
      const refused = run.memory.refused;
      if (refused.size >= BUYER_DISCOVERY.openRefusals)
        refused.delete(refused.keys().next().value!);
      refused.set(
        `${seller.nodeId} ${seller.owner}`,
        run.now + BUYER_DISCOVERY.openRefusalMs,
      );
    };
    if (verifyIdentities) {
      const sellers = batch.map((item) => item.seller);
      const trusted = await verifyIdentities(sellers, signal, decide);
      while (decided < batch.length) await decide(trusted[decided] === true);
    } else await decide(await verifyIdentity(batch[0]!.seller, signal));
    signal.throwIfAborted();
  }
}
