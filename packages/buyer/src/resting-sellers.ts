import type { SelectionRoute } from './free-route';
import type { LocalSellerStats } from './selection-stats';

type Rows = Map<string, LocalSellerStats>;
interface Selection {
  sellers: readonly { nodeId: string }[];
  pinnedNodeId?: string;
}

const FAILED_AT = new WeakMap<object, Map<string, number>>();
function failureTimes(owner: object) {
  let times = FAILED_AT.get(owner);
  if (!times) FAILED_AT.set(owner, (times = new Map()));
  return times;
}

function wake(stats: Rows, nodeId: string) {
  const row = stats.get(nodeId);
  if (row) stats.set(nodeId, { ...row, cooldownUntil: null });
}

export function wakeAwaited(stats: Rows, route: SelectionRoute | undefined) {
  if (route?.waitingFor && route.waitingFor === route.pinnedNodeId)
    wake(stats, route.waitingFor);
}

export function noteFailures(
  owner: object,
  before: ReadonlyMap<string, LocalSellerStats>,
  stats: ReadonlyMap<string, LocalSellerStats>,
) {
  const times = failureTimes(owner);
  for (const [nodeId, { cooldownUntil }] of stats)
    if (cooldownUntil === null) times.delete(nodeId);
    else if (cooldownUntil !== before.get(nodeId)?.cooldownUntil)
      times.set(nodeId, performance.now());
}

export function restingSellers(askedAt: number) {
  let resting = false;
  let asking = false;
  const found = () => resting && !asking;
  return {
    found,
    again() {
      if (!found()) return false;
      asking = true;
      return true;
    },
    served() {
      resting = false;
    },
    selecting(owner: object, config: Selection, stats: Rows, now: number) {
      const times = failureTimes(owner);
      const { sellers, pinnedNodeId } = config;
      for (const { nodeId } of sellers) {
        if (pinnedNodeId !== undefined && nodeId !== pinnedNodeId) continue;
        const until = stats.get(nodeId)?.cooldownUntil ?? now;
        if (until <= now || (times.get(nodeId) ?? -Infinity) >= askedAt)
          continue;
        resting = true;
        if (asking) wake(stats, nodeId);
      }
    },
  };
}
