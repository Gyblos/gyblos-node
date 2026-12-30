// The paid buyer's static refusals, raised before any payment.
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { BatchChannelError, batchError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import type { BuyerSessionOptions } from './buyer-session';
import { PAID_BUYER_CODES, type PaidBuyerCode } from './constants';
import type { SessionApproval } from './session-accounting';

export class PaidBuyerError extends Error {
  constructor(readonly code: PaidBuyerCode) {
    super(code);
    this.name = 'PaidBuyerError';
  }
}

export interface WalletBalanceShortfall {
  required_atomic: string;
  balance_atomic: string;
  network: string;
  mint: string;
  deposit_address: string;
}
export class InsufficientWalletBalanceError extends Error {
  readonly code = PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE;
  readonly neverSent = true;
  constructor(readonly shortfall: WalletBalanceShortfall) {
    super(PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE);
    this.name = 'InsufficientWalletBalanceError';
  }
}

export class UnfundedChannelError extends UnsentChannelLimitError {}

export function remoteBusy(error: unknown): boolean {
  return (
    error instanceof BatchClientError &&
    error.remote &&
    (error.code === SESSION_CODES.BUSY ||
      error.code === PAID_EXECUTION_CODES.BUSY)
  );
}
export function connectionLost(error: unknown): error is BatchClientError {
  return (
    error instanceof BatchClientError &&
    !error.remote &&
    error.code === PAID_EXECUTION_CODES.INTERNAL
  );
}
const CLOSE_MAY_LAND = new Set<string>([
  SESSION_CODES.UNAVAILABLE,
  SESSION_CODES.UNVERIFIED,
  PAID_EXECUTION_CODES.CANCELLED,
  PAID_EXECUTION_CODES.INTERNAL,
  PAID_EXECUTION_CODES.TIMEOUT,
]);
export const closeMayLand = (error: unknown) =>
  !(error instanceof BatchClientError) ||
  (error.sent && !(error.remote && !CLOSE_MAY_LAND.has(error.code)));
export const sellerUnreached = (error: unknown) =>
  connectionLost(error) && error.unreached;
export class PaidUndeliveredError extends BatchClientError {
  constructor(
    failure: unknown,
    readonly nodeId: string,
    readonly approval: SessionApproval,
    readonly revealed = false,
  ) {
    const { code, remote } = batchError(failure);
    super(code, true, remote);
    this.name = 'PaidUndeliveredError';
  }
}
export class UnsentSellerBusyError extends Error {
  readonly code:
    typeof BUYER_ROUTING_CODES.BUSY | typeof PAID_EXECUTION_CODES.PEER;
  readonly neverSent = true;
  constructor(
    readonly nodeId: string,
    readonly waitable = false,
    readonly unreached = false,
  ) {
    const code = unreached
      ? PAID_EXECUTION_CODES.PEER
      : BUYER_ROUTING_CODES.BUSY;
    super(code);
    this.code = code;
    this.name = 'UnsentSellerBusyError';
  }
}
export class UnsentBalanceFreeingError extends Error {
  readonly code = PAID_BUYER_CODES.BALANCE_FREEING;
  readonly neverSent = true;
  constructor(
    readonly nodeId: string,
    options?: { cause?: unknown },
  ) {
    super(PAID_BUYER_CODES.BALANCE_FREEING, options);
    this.name = 'UnsentBalanceFreeingError';
  }
}
export class RefusedChannelPreparation extends BatchChannelError {}
export async function verifyPreparationRefusal(
  error: unknown,
  inspect: BuyerSessionOptions<BatchDestination>['inspect'],
  sellerNodeId: string,
) {
  if (!(error instanceof RefusedChannelPreparation)) return;
  const stored = await inspect();
  if (stored && !stored.empty) return;
  const retired = stored?.retiredSellerNodeIds?.includes(sellerNodeId);
  throw new UnsentSellerBusyError(sellerNodeId, !retired);
}
