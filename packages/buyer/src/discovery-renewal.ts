import type { DiscoverOptions } from './discovery';
import type {
  BuyerSelectionConfig,
  StaticControlSeller,
} from './selection-config';

export function unlistedSellers(
  config: BuyerSelectionConfig,
  options: Pick<DiscoverOptions, 'openRelay' | 'excluded'>,
  accepted: readonly StaticControlSeller[],
  listed: ReadonlySet<string>,
  usable: readonly StaticControlSeller[],
): ReadonlySet<string> {
  const pinned = config.pinnedNodeId;
  if (usable.some(({ nodeId }) => !pinned || nodeId === pinned))
    return new Set();
  const expected = accepted.map(({ nodeId }) => nodeId);
  if (
    pinned &&
    options.openRelay &&
    !options.excluded?.has(pinned) &&
    !config.sellers.some(({ nodeId }) => nodeId === pinned)
  )
    expected.push(pinned);
  return new Set(
    expected.filter(
      (nodeId) => (!pinned || nodeId === pinned) && !listed.has(nodeId),
    ),
  );
}
