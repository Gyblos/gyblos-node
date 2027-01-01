import type { Figure } from '../components/board/constants';
import type { ModelStat, PaymentSide, SellerDay } from './collector-shape';
import { DISPLAY, NODE_STATE, SELLER_STATUS } from './constants';
import type { DiscoverySnapshot, OfferedModel } from './discovery';
import type { ModelIdentity } from './discovery-shape';
import {
  latencyFigure,
  rateFigure,
  requestsFigure,
  sidesFigure,
  speedFigure,
} from './figures';
import { mergedLatency } from './latency';
import type { GithubAccount, NodeState } from './network-status';
import { modelKey, uptimeRatio } from './offers';
import { sellerDisplayName } from './seller-identity';
import { requestsKnown, sideFigures } from './usage';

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
    weekUptime: (listed && uptimeRatio(listed, DISPLAY.weekWindow)) ?? null,
    offers: listed?.models ?? [],
  };
}

type SpeedSide = {
  decode: { tokensPerSecond: { p50Min: number | null } } | null;
} | null;

export function sellerSpeed(
  models: readonly { paid: SpeedSide; free: SpeedSide }[],
  side: PaymentSide,
) {
  const speeds = models.flatMap((model) => {
    const speed = model[side]?.decode?.tokensPerSecond.p50Min ?? null;
    return speed === null ? [] : [speed];
  });
  return speeds.length === 1 ? speeds[0]! : null;
}

export const buyerWait = (models: readonly ModelStat[], side: PaymentSide) =>
  mergedLatency(
    models.map((model) => model[side]?.firstText),
    DISPLAY.median,
  );

export function sellerTotals(days: readonly SellerDay[]) {
  const active = days.filter((day) => day.free || day.paid);
  return {
    active,
    free: sideFigures(active.map((day) => day.free)),
    paid: sideFigures(active.map((day) => day.paid)),
  };
}

function allModelsListed(
  days: readonly SellerDay[],
  models: readonly ModelStat[],
) {
  const { free, paid } = sellerTotals(days);
  const listed = (side: PaymentSide) =>
    sideFigures(models.map((model) => model[side])).requests;
  return listed('free') >= free.requests && listed('paid') >= paid.requests;
}

export function modelRequestsFigure(
  {
    days,
    models,
  }: { days: readonly SellerDay[]; models: readonly ModelStat[] },
  model: ModelIdentity,
) {
  const key = modelKey(model);
  const stat = models.find((entry) => modelKey(entry) === key);
  return requestsFigure(
    stat?.paid?.requests.headline ?? 0,
    stat?.free?.requests.headline ?? 0,
    requestsKnown(days) && allModelsListed(days, models),
  );
}

export function sellerFigures({
  days,
  models,
}: {
  days: readonly SellerDay[];
  models: readonly ModelStat[];
}) {
  const totals = sellerTotals(days);
  const sides = (read: (side: PaymentSide) => Figure | null) =>
    sidesFigure(read('paid'), read('free'));
  return {
    requests: requestsFigure(
      totals.paid.requests,
      totals.free.requests,
      requestsKnown(days),
    ),
    success: sides((side) => rateFigure(totals[side].successRate)),
    firstToken: sides((side) => latencyFigure(totals[side].firstToken)),
    buyerWait: sides((side) => latencyFigure(buyerWait(models, side))),
    speed: sides((side) => speedFigure(sellerSpeed(models, side))),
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
