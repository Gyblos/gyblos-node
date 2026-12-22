import type { ModelStat, SellerDay } from './collector-shape';
import { DISPLAY, NODE_STATE, SELLER_STATUS } from './constants';
import type { DiscoverySnapshot, OfferedModel } from './discovery';
import type { GithubAccount, NodeState } from './network-status';
import { uptimeRatio } from './offers';
import { sellerDisplayName } from './seller-identity';
import { sideFigures } from './usage';

export type SellerStatus = NodeState | typeof SELLER_STATUS.unknown;
export const SELLER_STATUS_LABELS: Record<SellerStatus, string> = {
  online: 'Online',
  offline: 'Offline',
  unpublished: 'Not published',
  [SELLER_STATUS.unknown]: 'Not in the index',
};

export interface SellerProfile {
  nodeId: string;
  status: SellerStatus;
  name: string | null;
  github: GithubAccount | null;
  owner: string | null;
  ownerShared: boolean;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  dayUptime: number | null;
  weekUptime: number | null;
  offers: OfferedModel[];
}

function sellerStatus(
  state: NodeState | undefined,
  listed: boolean,
  networkStale: boolean,
): SellerStatus {
  if (listed && (networkStale || !state)) return NODE_STATE.online;
  if (networkStale && state === NODE_STATE.online) return NODE_STATE.offline;
  return state ?? SELLER_STATUS.unknown;
}

export function sellerProfile(
  nodeId: string,
  snapshot: DiscoverySnapshot,
): SellerProfile {
  const listed = snapshot.sellers.find((seller) => seller.nodeId === nodeId);
  const node = snapshot.network?.nodes.find((entry) => entry.nodeId === nodeId);
  const owner = listed?.owner ?? null;
  return {
    nodeId,
    status: sellerStatus(
      node?.state,
      !!listed,
      snapshot.networkDatedAt !== null,
    ),
    name: sellerDisplayName(node?.name ?? null),
    github: node?.github ?? null,
    owner,
    ownerShared: snapshot.sellers.some(
      (seller) => seller.owner === owner && seller.nodeId !== nodeId,
    ),
    firstSeenAt: node?.firstSeenAt ?? listed?.uptime?.firstSeenAt ?? null,
    lastSeenAt: node?.lastSeenAt ?? null,
    dayUptime: (listed && uptimeRatio(listed, DISPLAY.dayWindow)) ?? null,
    weekUptime: (listed && uptimeRatio(listed, DISPLAY.weekWindow)) ?? null,
    offers: listed?.models ?? [],
  };
}

type SpeedSide = {
  decode: { tokensPerSecond: { p50Min: number | null } } | null;
} | null;

export function sellerSpeed(
  models: readonly { paid: SpeedSide; free: SpeedSide }[],
  side: 'paid' | 'free',
) {
  const speeds = models.flatMap((model) => {
    const speed = model[side]?.decode?.tokensPerSecond.p50Min ?? null;
    return speed === null ? [] : [speed];
  });
  return speeds.length === 1 ? speeds[0]! : null;
}

export function sellerTotals(days: readonly SellerDay[]) {
  const active = days.filter((day) => day.free || day.paid);
  return {
    active,
    free: sideFigures(active.map((day) => day.free)),
    paid: sideFigures(active.map((day) => day.paid)),
    authorized: active.reduce(
      (sum, day) => sum + BigInt(day.paid?.authorizedAtomic ?? '0'),
      0n,
    ),
  };
}

export function unknownSeller(
  nodeId: string,
  snapshot: DiscoverySnapshot,
  stats: {
    days: readonly SellerDay[];
    models: readonly ModelStat[];
    error: string | null;
  },
) {
  if (snapshot.error || stats.error || stats.models.length) return false;
  if (!snapshot.network || snapshot.network.truncated) return false;
  if (snapshot.datedAt !== null || snapshot.networkDatedAt !== null)
    return false;
  if (sellerProfile(nodeId, snapshot).status !== SELLER_STATUS.unknown)
    return false;
  return sellerTotals(stats.days).active.length === 0;
}
