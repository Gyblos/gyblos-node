import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import { CHANNEL_ACTIONS, type ChannelAction } from './constants';

interface ChannelRow {
  legacy?: boolean;
  requestId: string | null;
  uncertain: boolean;
  ready: boolean;
  terms: Pick<
    PaymentSessionTerms,
    'expiresAt' | 'depositAtomic' | 'sellerNodeId'
  >;
  refundedAtomic: string;
  stored?: {
    snapshot: SessionSnapshot;
    pendingRequestId?: string;
    approvedRequestId?: string;
    pending: boolean;
    recoverable: boolean;
    openingPending?: boolean;
    openingReturned?: boolean;
    archivedProof?: boolean;
    settled?: boolean;
    notCreated?: boolean;
    settlementRefundAtomic?: string;
    released?: boolean;
    empty?: boolean;
    lastActivity: number;
    recharged?: { pendingAtomic?: string; landedAtomic?: string };
  };
}

export const rechargeOnItsWay = (stored: ChannelRow['stored']) =>
  stored?.recharged?.pendingAtomic !== undefined &&
  stored.recharged.landedAtomic === undefined;

function eligibleChannel(row: ChannelRow) {
  const { stored } = row;
  if (
    !stored ||
    !row.ready ||
    row.requestId !== null ||
    stored.pending ||
    stored.recoverable ||
    stored.notCreated ||
    stored.empty ||
    stored.released ||
    !stored.snapshot.channelId ||
    stored.snapshot.reservedAtomic !== '0'
  )
    return undefined;
  return stored;
}

export function idleReleaseAllowed(row: ChannelRow, now: number) {
  const stored = eligibleChannel(row);
  return (
    !row.uncertain &&
    stored?.snapshot.state === SESSION_STATES.OPEN &&
    !stored.openingPending &&
    !stored.openingReturned &&
    now < row.terms.expiresAt
  );
}

function approvedBillAction(row: ChannelRow) {
  const stored = row.stored;
  if (
    row.ready &&
    row.requestId !== null &&
    stored?.approvedRequestId === row.requestId &&
    stored.snapshot.channelId &&
    !stored.openingPending &&
    !stored.notCreated &&
    !stored.released &&
    !stored.empty
  ) {
    if (stored.snapshot.state === SESSION_STATES.OPEN)
      return CHANNEL_ACTIONS.OBSERVE;
    if (stored.snapshot.state === SESSION_STATES.CLOSED && stored.settled)
      return CHANNEL_ACTIONS.CREDIT;
  }
  return CHANNEL_ACTIONS.HOLD;
}

function expiredRequestAction(row: ChannelRow, now: number) {
  const stored = row.stored;
  if (
    !row.ready ||
    !stored?.snapshot.channelId ||
    stored.pendingRequestId !== row.requestId ||
    stored.openingPending ||
    stored.notCreated ||
    stored.released ||
    stored.empty ||
    now < row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs
  )
    return CHANNEL_ACTIONS.HOLD;
  const { state } = stored.snapshot;
  if (state === SESSION_STATES.CLOSED && stored.settled)
    return CHANNEL_ACTIONS.CREDIT;
  return stored.pending &&
    (state === SESSION_STATES.OPEN || state === SESSION_STATES.CLOSING)
    ? CHANNEL_ACTIONS.RECOVER
    : CHANNEL_ACTIONS.HOLD;
}

function unwrittenRequest(row: ChannelRow) {
  const { stored } = row;
  return (
    !row.legacy &&
    row.ready &&
    row.uncertain &&
    row.requestId !== null &&
    (stored?.empty ||
      (stored?.snapshot.state === SESSION_STATES.OPEN &&
        (stored.snapshot.cumulativeAtomic === '0' || stored.openingPending) &&
        !stored.pending))
  );
}

export function channelAction(
  row: ChannelRow,
  now: number,
  review?: { seller?: string },
  idleMs: number = BATCH_SESSION_DEFAULTS.idleMs,
): ChannelAction {
  if (!review && row.uncertain && row.requestId !== null)
    return unwrittenRequest(row)
      ? CHANNEL_ACTIONS.RELEASE
      : expiredRequestAction(row, now);
  if (review && review.seller === undefined && row.stored?.approvedRequestId)
    return approvedBillAction(row);
  const opening = row.stored;
  if (
    review?.seller === row.terms.sellerNodeId &&
    row.ready &&
    (row.requestId !== null || row.uncertain) &&
    opening?.snapshot.channelId &&
    (opening.openingPending || opening.notCreated) &&
    !opening.recoverable &&
    !opening.released &&
    !opening.empty &&
    opening.snapshot.cumulativeAtomic === '0'
  ) {
    if (
      opening.snapshot.state === SESSION_STATES.OPEN ||
      opening.snapshot.state === SESSION_STATES.OPENING
    )
      return CHANNEL_ACTIONS.PROBE;
    if (
      opening.snapshot.state === SESSION_STATES.CLOSED &&
      opening.openingReturned &&
      opening.settled &&
      opening.archivedProof &&
      !opening.pending &&
      opening.snapshot.reservedAtomic === '0' &&
      opening.settlementRefundAtomic !== undefined &&
      BigInt(opening.settlementRefundAtomic) >=
        BigInt(row.terms.depositAtomic) &&
      (row.refundedAtomic === '0' ||
        row.refundedAtomic === opening.settlementRefundAtomic)
    )
      return CHANNEL_ACTIONS.CREDIT;
  }
  const stored = eligibleChannel(row);
  if (!stored)
    return unwrittenRequest(row)
      ? CHANNEL_ACTIONS.RELEASE
      : CHANNEL_ACTIONS.HOLD;
  const { terms } = row;
  const { state } = stored.snapshot;
  if (row.uncertain)
    return row.legacy &&
      stored.openingPending &&
      stored.snapshot.cumulativeAtomic === '0' &&
      (state === SESSION_STATES.OPENING || state === SESSION_STATES.OPEN)
      ? CHANNEL_ACTIONS.PROBE
      : CHANNEL_ACTIONS.HOLD;
  if (state === SESSION_STATES.CLOSED)
    return row.refundedAtomic === '0' &&
      stored.settlementRefundAtomic !== undefined &&
      stored.settlementRefundAtomic !== '0'
      ? CHANNEL_ACTIONS.CREDIT
      : CHANNEL_ACTIONS.HOLD;
  if (state === SESSION_STATES.CLOSING)
    return review ? CHANNEL_ACTIONS.OBSERVE : CHANNEL_ACTIONS.RECOVER;
  if (stored.openingPending && stored.snapshot.cumulativeAtomic === '0')
    return CHANNEL_ACTIONS.PROBE;
  if (state !== SESSION_STATES.OPEN) return CHANNEL_ACTIONS.HOLD;
  if (review) return CHANNEL_ACTIONS.OBSERVE;
  if (now >= terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs)
    return CHANNEL_ACTIONS.RECOVER;
  if (
    rechargeOnItsWay(stored) ||
    now >= terms.expiresAt ||
    now - stored.lastActivity >= idleMs
  )
    return CHANNEL_ACTIONS.OBSERVE;
  return CHANNEL_ACTIONS.HOLD;
}
