import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_STATES,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import { CHANNEL_ACTIONS, type ChannelAction } from './constants';

interface ChannelRow {
  legacy?: boolean;
  requestId: string | null;
  uncertain: boolean;
  ready: boolean;
  terms: { expiresAt: number };
  refundedAtomic: string;
  stored?: {
    snapshot: SessionSnapshot;
    pending: boolean;
    recoverable: boolean;
    openingPending?: boolean;
    openingReturned?: boolean;
    notCreated?: boolean;
    settlementRefundAtomic?: string;
    released?: boolean;
    empty?: boolean;
    settledPartial?: boolean;
    lastActivity: number;
  };
}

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
    !stored.settledPartial &&
    !stored.openingPending &&
    !stored.openingReturned &&
    now < row.terms.expiresAt
  );
}

export function channelAction(row: ChannelRow, now: number): ChannelAction {
  const stored = eligibleChannel(row);
  if (!stored) return CHANNEL_ACTIONS.HOLD;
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
  if (state === SESSION_STATES.CLOSING) return CHANNEL_ACTIONS.RECOVER;
  if (stored.openingPending) return CHANNEL_ACTIONS.PROBE;
  if (state !== SESSION_STATES.OPEN) return CHANNEL_ACTIONS.HOLD;
  if (now >= terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs)
    return CHANNEL_ACTIONS.RECOVER;
  if (
    now >= terms.expiresAt ||
    now - stored.lastActivity >= BATCH_SESSION_DEFAULTS.idleMs
  )
    return CHANNEL_ACTIONS.OBSERVE;
  return CHANNEL_ACTIONS.HOLD;
}
