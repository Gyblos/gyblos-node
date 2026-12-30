// Reusable session ports: buyer approval follows independently verified usage, never a prepaid charge.
// SDK payloads are opaque private values; no engine, filesystem, transport or chain access here.
import {
  SESSION_CODES,
  type SessionCode,
  type SessionState,
} from './sessions/constants';

export { merchantBatchBytes, merchantLineBytes } from './sessions/merchant';
export type { SessionState, SessionCode } from './sessions/constants';
export {
  PAYMENT_SESSION,
  SESSION_CODES,
  OPENING_STATUS,
  type OpeningStatus,
  SESSION_REFUND_TEXT,
  SESSION_STATES,
} from './sessions/constants';
// cause: the original failure a generic code replaced, for local diagnostics only; never sent to a peer.
export class PaymentSessionError extends Error {
  constructor(
    readonly code: SessionCode,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = 'PaymentSessionError';
  }
}
export class UnsentChannelLimitError extends PaymentSessionError {
  constructor(readonly nodeId: string) {
    super(SESSION_CODES.LIMIT);
  }
}
export class UnsentChannelCountError extends UnsentChannelLimitError {}

export function sessionFail(code: SessionCode = SESSION_CODES.INVALID): never {
  throw new PaymentSessionError(code);
}
export interface PaymentSessionTerms {
  buyer: string;
  buyerNodeId: string;
  owner: string;
  sellerNodeId: string;
  network: string;
  mint: string;
  payTo: string;
  feePayer: string;
  authorizer: string;
  treasury: string;
  protocolFeeBps: number;
  depositAtomic: string;
  expiresAt: number;
  withdrawDelaySeconds: number;
}
export interface SessionRequest {
  requestId: string;
  requestDigest: string;
  maxAtomic: string;
}
export interface SessionBill extends SessionRequest {
  chargedAtomic: string;
  cumulativeAtomic: string;
}
export interface SessionVoucher {
  channelId: string;
  maxClaimableAmount: string;
  expiresAt: number;
  signature: string;
}
export interface SessionSnapshot {
  expiresAt: number;
  channelId: string;
  state: SessionState;
  cumulativeAtomic: string;
  reservedAtomic: string;
}
export function returnsDeposit(
  settled: Pick<SessionSettlement, 'chargedAtomic' | 'refundedAtomic'>,
  depositAtomic: string,
) {
  return (
    settled.chargedAtomic === '0' &&
    BigInt(settled.refundedAtomic ?? '0') >= BigInt(depositAtomic)
  );
}
export interface SessionSettlement {
  channelId: string;
  chargedAtomic: string;
  refundedAtomic: string | null;
  transaction: string | null;
  unproven?: true;
  refundLost?: true;
}
export type SettledAmounts = Pick<
  SessionSettlement,
  'chargedAtomic' | 'refundedAtomic' | 'refundLost'
>;
export const settledAmounts = ({
  chargedAtomic,
  refundedAtomic,
  refundLost,
}: SettledAmounts): SettledAmounts => ({
  chargedAtomic,
  refundedAtomic,
  ...(refundLost && { refundLost }),
});
export interface SessionSeller {
  observeSettlement?(): Promise<SessionSettlement | undefined>;
  open(payload: string): Promise<SessionSnapshot>;
  reserve(request: SessionRequest, peer: string): Promise<void>;
  finish(requestId: string, chargedAtomic: string): Promise<SessionBill>;
  recoverBill?(requestId: string): Promise<SessionBill | undefined>;
  releaseUnbilled?(requestId: string): Promise<boolean>;
  accept(
    bill: SessionBill,
    voucher: SessionVoucher,
    peer: string,
  ): Promise<void>;
  depositAtomic?(): string;
  topUp?(
    request: import('./session-top-up').SessionTopUp,
    peer: string,
  ): Promise<string>;
  close(): Promise<SessionSettlement>;
  closeQuiet?(starting: () => boolean): Promise<void>;
  tick(): Promise<SessionSettlement | undefined>;
  snapshot(): SessionSnapshot;
  dispose(): Promise<void>;
}
export interface SellerProof {
  channelId: string;
  requestId: string;
  requestDigest?: string;
  cumulativeAtomic: string;
}
export const SESSION_TOP_UP_STATUS = {
  UNKNOWN: 'unknown',
  LANDED: 'landed',
  SETTLED: 'settled',
} as const;
export type SessionTopUpStatus =
  (typeof SESSION_TOP_UP_STATUS)[keyof typeof SESSION_TOP_UP_STATUS];
export interface SessionBuyerTopUp {
  pending(): import('./session-top-up').SessionTopUp | undefined;
  landed(): boolean;
  doubtful(): boolean;
  halted(): boolean;
  halt(): Promise<void>;
  prepare(
    signal: AbortSignal,
  ): Promise<
    (amountAtomic: string) => Promise<import('./session-top-up').SessionTopUp>
  >;
  settle(
    acknowledged: boolean,
    signal: AbortSignal,
  ): Promise<SessionTopUpStatus>;
}
export interface SessionBuyer {
  depositAtomic?(): string;
  topUp?: SessionBuyerTopUp;
  releaseDeclined?(
    channelId: string,
    request: SessionRequest,
    counted: boolean,
    proof?: SessionSnapshot,
  ): Promise<void>;
  releaseAbandoned?(
    confirm: (proof: SellerProof) => Promise<boolean | SessionSnapshot>,
  ): Promise<boolean>;
  openingRecovery?: {
    claim(): Promise<boolean>;
    pending(): boolean;
    refused(): Promise<void>;
    landed(): Promise<void>;
    status(
      signal: AbortSignal,
    ): Promise<import('./sessions/constants').OpeningStatus>;
  };
  open(check?: () => void): Promise<string>;
  begin(request: SessionRequest): Promise<void>;
  acknowledge(requestId: string): Promise<void>;
  reconcile(
    observe: (channelId: string) => Promise<SessionSettlement | undefined>,
  ): Promise<SessionSettlement | undefined>;
  closing?(): Promise<void>;
  closedByOwner?(): Promise<void>;
  recoverApproval(): Promise<
    { bill: SessionBill; voucher: SessionVoucher } | undefined
  >;
  approve(bill: SessionBill, verifiedAtomic: string): Promise<SessionVoucher>;
  snapshot(): SessionSnapshot;
  dispose(): Promise<void>;
}
