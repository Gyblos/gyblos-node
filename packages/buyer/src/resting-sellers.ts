import type { SelectionRoute } from './free-route';
import type { SnapshotCache } from './selection-cache';
import type { BuyerSelectionConfig } from './selection-config';
import type { LocalSellerStats } from './selection-stats';
import {
  reportSellerFailure,
  type SellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

type Rows = Map<string, LocalSellerStats>;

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

export function questionRests(askedAt: number) {
  const resting = new Map<string, () => boolean>();
  let asking = false;
  const found = () => !asking && [...resting.values()].some((free) => free());
  return {
    askedAt,
    found,
    asking: () => asking,
    rests: (nodeId: string, free: () => boolean) =>
      void resting.set(nodeId, free),
    failed: (nodeId: string) => void resting.delete(nodeId),
    again() {
      if (!found()) return false;
      asking = true;
      return true;
    },
    served() {
      resting.clear();
    },
  };
}

export function restingSellers(
  owner: object,
  question: ReturnType<typeof questionRests> | undefined,
) {
  const times = failureTimes(owner);
  const woken = new Map<string, LocalSellerStats>();
  return {
    choosing(
      config: BuyerSelectionConfig,
      stats: Rows,
      route: SelectionRoute | undefined,
      snapshots: Pick<SnapshotCache, 'retiring'>,
      now: number,
    ): BuyerSelectionConfig {
      const { sellers, pinnedNodeId } = config;
      const pinned = pinnedNodeId !== undefined;
      if (route?.waitingFor && route.waitingFor === route.pinnedNodeId)
        wake(stats, route.waitingFor);
      if (!question) return config;
      for (const { nodeId } of sellers) {
        const row = stats.get(nodeId);
        const cooling = (row?.cooldownUntil ?? now) > now;
        if (
          (pinned && nodeId !== pinnedNodeId) ||
          (!cooling && !snapshots.retiring(nodeId)) ||
          (times.get(nodeId) ?? -Infinity) >= question.askedAt
        )
          continue;
        question.rests(nodeId, () => !pinned || !snapshots.retiring(nodeId));
        if (!row || !cooling || !question.asking()) continue;
        woken.set(nodeId, row);
        wake(stats, nodeId);
      }
      return question.asking() ? { ...config, awaitClosed: true } : config;
    },
    watching: ({
      onSellerFailure: report,
    }: {
      onSellerFailure?: SellerFailureReporter;
    }) => ({
      onSellerFailure(failure: SellerFailure) {
        times.set(failure.nodeId, performance.now());
        question?.failed(failure.nodeId);
        reportSellerFailure(report, failure);
      },
    }),
    chosen(stats: Rows) {
      for (const [nodeId, row] of woken) {
        const now = stats.get(nodeId);
        if (now?.cooldownUntil === null && now.successes === row.successes)
          stats.set(nodeId, row);
      }
    },
  };
}
