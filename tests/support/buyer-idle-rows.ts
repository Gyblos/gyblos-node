import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type SessionState,
} from '@gyblos/protocol/payment-session';

export const NOW = 1_000_000;
export const HOUR = 3_600_000;
export const DEPOSIT = '1000000';
export const QUESTION = '20000';
export const OPENING = 'opening-seller';

export interface Row {
  cumulative?: string;
  deposit?: string;
  lastActivity?: number;
  ready?: boolean;
  requestId?: string | null;
  uncertain?: boolean;
  state?: SessionState;
  reserved?: string;
  pending?: boolean;
  recoverable?: boolean;
  openingPending?: boolean;
  notCreated?: boolean;
  released?: boolean;
  empty?: boolean;
  legacy?: boolean;
  expiresAt?: number;
  channelId?: string;
}

export function row(sellerNodeId: string, options: Row = {}): BatchPoolEntry {
  const depositAtomic = options.deposit ?? DEPOSIT;
  const expiresAt = options.expiresAt ?? NOW + HOUR;
  const terms = {
    buyer: 'synthetic-buyer',
    buyerNodeId: 'synthetic-buyer-node',
    owner: 'synthetic-owner',
    sellerNodeId,
    network: 'synthetic-network',
    mint: 'synthetic-mint',
    payTo: 'synthetic-pay-to',
    feePayer: 'synthetic-fee-payer',
    authorizer: 'synthetic-authorizer',
    treasury: 'synthetic-treasury',
    protocolFeeBps: 0,
    depositAtomic,
    expiresAt,
    withdrawDelaySeconds: 900,
  };
  return {
    terms,
    legacy: options.legacy ?? false,
    ready: options.ready ?? true,
    requestId: options.requestId ?? null,
    uncertain: options.uncertain ?? false,
    refundedAtomic: '0',
    stored: {
      terms,
      snapshot: {
        channelId: options.channelId ?? `channel-${sellerNodeId}`,
        state: options.state ?? SESSION_STATES.OPEN,
        expiresAt,
        cumulativeAtomic: options.cumulative ?? '728',
        reservedAtomic: options.reserved ?? '0',
      },
      pending: options.pending ?? false,
      recoverable: options.recoverable ?? false,
      lastActivity: options.lastActivity ?? 0,
      ...(options.openingPending && { openingPending: true as const }),
      ...(options.notCreated && { notCreated: true as const }),
      ...(options.released && { released: true as const }),
      ...(options.empty && { empty: true as const }),
    },
  };
}
