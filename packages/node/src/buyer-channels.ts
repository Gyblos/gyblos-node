import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { rechargeOnItsWay } from '@gyblos/core/channel-reconcile';
import {
  batchSessionSpent,
  entryHeld,
  inspectBatchPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import {
  buyerWalletChannels,
  type WalletChannels,
} from '@gyblos/payments-upto/buyer-funding';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_STATES,
  sessionFail,
  type SettledAmounts,
} from '@gyblos/protocol/payment-session';

import {
  readChannelUsage,
  recordChannelClosed,
  type ChannelUsage,
} from './buyer-channel-usage';
import {
  BUYER_CHANNEL_CAUSES,
  BUYER_CHANNEL_LISTING,
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_VIEW_TRANSITIONS,
  type BuyerChannelCause,
  type BuyerChannelState,
} from './constants';
import type { RpcFetch } from './request-timing';
import { loadRole, roleNetwork } from './roles';

export type { WalletChannels };

export interface BuyerChannelRow {
  sellerNodeId: string;
  seller: string;
  channelId: string;
  state: BuyerChannelState;
  usedAtomic: string;
  depositAtomic: string;
  depositPending: boolean;
  refundSettled: boolean;
  expiresAt: number;
  returnsAtomic: string | null;
  refundLost?: true;
  withdrawDelaySeconds: number;
  legacy: boolean;
}

interface BuyerChannelListing extends BuyerChannelRow {
  models: string[];
  closedAt: number | null;
}

export interface BuyerChannelClose {
  channelId: string;
  settlement?: SettledAmounts;
}

function depositPending(entry: BatchPoolEntry) {
  const stored = entry.stored;
  return (
    !stored ||
    (stored.openingPending === true &&
      stored.snapshot.cumulativeAtomic === '0') ||
    stored.snapshot.state === SESSION_STATES.OPENING
  );
}

function questionWaitsForOpening(entry: BatchPoolEntry) {
  return (
    entry.requestId !== null &&
    entry.stored !== undefined &&
    !entry.stored.pending &&
    entry.stored.notCreated !== true &&
    depositPending(entry)
  );
}

function channelState(entry: BatchPoolEntry, now: number): BuyerChannelState {
  const stored = entry.stored;
  const expiresAt = entry.terms.expiresAt;
  const causes: Record<BuyerChannelCause, boolean> = {
    [BUYER_CHANNEL_CAUSES.UNCERTAIN_REQUEST]:
      entry.uncertain && !questionWaitsForOpening(entry),
    [BUYER_CHANNEL_CAUSES.SESSION_CLOSED]:
      stored?.snapshot.state === SESSION_STATES.CLOSED,
    [BUYER_CHANNEL_CAUSES.CHANNEL_OPENING]:
      !stored ||
      stored.openingPending === true ||
      stored.snapshot.state === SESSION_STATES.OPENING,
    [BUYER_CHANNEL_CAUSES.CHANNEL_CLOSING]:
      stored?.snapshot.state === SESSION_STATES.CLOSING,
    [BUYER_CHANNEL_CAUSES.WITHDRAW_WINDOW]:
      now >= expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs,
    [BUYER_CHANNEL_CAUSES.CHANNEL_EXPIRED]: now >= expiresAt,
    [BUYER_CHANNEL_CAUSES.EXPIRING_WINDOW]:
      now >= expiresAt - BUYER_CHANNEL_LISTING.expiringMs,
    [BUYER_CHANNEL_CAUSES.CHANNEL_RECHARGING]: rechargeOnItsWay(stored),
    [BUYER_CHANNEL_CAUSES.CHANNEL_LIVE]: true,
  };
  const transition = BUYER_CHANNEL_VIEW_TRANSITIONS.find(
    (rule) => causes[rule.cause],
  );
  return transition === undefined ? sessionFail() : transition.to;
}

function holdsNoChannel(entry: BatchPoolEntry) {
  const stored = entry.stored;
  return (
    !entry.uncertain &&
    (stored?.notCreated === true ||
      stored?.released === true ||
      stored?.empty === true)
  );
}

function used({ stored }: BatchPoolEntry) {
  return stored ? batchSessionSpent(stored) : '0';
}

function returns(entry: BatchPoolEntry, state: BuyerChannelState) {
  if (state === BUYER_CHANNEL_STATES.UNCERTAIN) return null;
  if (state === BUYER_CHANNEL_STATES.CLOSED && entry.refundedAtomic !== '0')
    return entry.refundedAtomic;
  if (entry.stored?.settled) return entry.stored.settlementRefundAtomic ?? null;
  return String(BigInt(entryHeld(entry)) - BigInt(used(entry)));
}

export function buyerChannelRows(
  entries: readonly BatchPoolEntry[],
  now: number,
): BuyerChannelRow[] {
  return entries.flatMap((entry) => {
    if (holdsNoChannel(entry)) return [];
    const state = channelState(entry, now);
    return [
      {
        sellerNodeId: entry.terms.sellerNodeId,
        seller: entry.terms.owner,
        channelId: entry.stored?.snapshot.channelId ?? '',
        state,
        usedAtomic: used(entry),
        depositAtomic: entryHeld(entry),
        depositPending: depositPending(entry),
        refundSettled: entry.stored?.settling === true,
        expiresAt: entry.terms.expiresAt,
        returnsAtomic: returns(entry, state),
        ...(entry.stored?.refundLost && { refundLost: true as const }),
        withdrawDelaySeconds: entry.terms.withdrawDelaySeconds,
        legacy: entry.legacy,
      },
    ];
  });
}

async function usageOf(
  paths: ReturnType<typeof batchPoolPathsIn>,
  row: BuyerChannelRow,
  now: number,
): Promise<ChannelUsage | null> {
  if (!row.channelId) return null;
  if (row.state !== BUYER_CHANNEL_STATES.CLOSED)
    return readChannelUsage(paths, row.sellerNodeId);
  return recordChannelClosed(
    paths,
    row.sellerNodeId,
    row.channelId,
    now,
    row.expiresAt,
  ).catch(() => readChannelUsage(paths, row.sellerNodeId));
}

export async function listBuyerChannels(
  environment: HomeEnvironment,
  now: number,
): Promise<BuyerChannelListing[]> {
  const paths = batchPoolPathsIn(environment);
  const rows = buyerChannelRows(await inspectBatchPool(paths), now);
  return Promise.all(
    rows.map(async (row) => {
      const usage = await usageOf(paths, row, now);
      const own = usage?.channelId === row.channelId ? usage : null;
      return {
        ...row,
        models: own?.models ?? [],
        closedAt: own?.closedAt ?? null,
      };
    }),
  );
}

export const unclosedChannels = (
  entries: readonly BatchPoolEntry[],
  now: number,
) =>
  entries.flatMap((entry) => {
    const { channelId } = entry.stored?.snapshot ?? {};
    return channelId && channelState(entry, now) !== BUYER_CHANNEL_STATES.CLOSED
      ? [{ channelId, openSlot: entry.stored?.openSlot }]
      : [];
  });

export async function readWalletChannels(
  environment: HomeEnvironment,
  fetcher?: RpcFetch,
): Promise<WalletChannels | null> {
  if (!(await roleNetwork(P2P_ROLES.BUYER, environment)))
    return { wallet: null, channels: [], returned: [] };
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  if (role.role !== P2P_ROLES.BUYER) return null;
  const entries = await inspectBatchPool(batchPoolPathsIn(environment));
  const own = unclosedChannels(entries, Date.now());
  return buyerWalletChannels(role.buyer, role.rpcUrl, role.mint, fetcher, own);
}
