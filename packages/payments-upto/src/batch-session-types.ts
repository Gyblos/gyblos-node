// Adapter-owned durable state and SDK ports; opaque payment credentials never cross into UI or logs.
import type {
  MessagePartialSigner,
  TransactionPartialSigner,
} from '@solana/kit';
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from '@x402/core/types';
import type {
  BatchChannelConfig,
  BatchDepositPayload,
  BatchFacilitatorPayload,
} from '@x402/svm';

import type {
  PAYMENT_SESSION,
  PaymentSessionTerms,
  SessionBill,
  SessionBuyer,
  SessionRequest,
  SessionSeller,
  SessionSettlement,
  SessionState,
  SessionVoucher,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import type { BatchStoredSession } from './batch-session-state';
import type { BATCH_BLOCK_STATE, BATCH_RENEWAL_STATE } from './constants';

export type OpeningHints = Map<
  string,
  { readonly signature: string; readonly rpc?: symbol }
>;

export interface UnconfirmedDeposit {
  channelId: string;
  depositAtomic: string;
  openSlot: string;
}
export interface BatchBuyerBackend {
  availableBalance?(
    terms: PaymentSessionTerms,
    signal: AbortSignal,
    unconfirmed?: readonly UnconfirmedDeposit[],
  ): Promise<string | null>;
  inspect(): Promise<BatchStoredSession | undefined>;
  create(terms: PaymentSessionTerms): Promise<SessionBuyer>;
  observe(
    channelId: string,
    signal?: AbortSignal,
  ): Promise<SessionSettlement | undefined>;
  renew?(
    expectedChannelId: string,
    terms: PaymentSessionTerms,
    switchSeller?: boolean,
    retire?: boolean,
    pooled?: boolean,
    hints?: OpeningHints,
  ): Promise<void>;
  admitRenewal?(terms: PaymentSessionTerms, retire: boolean): Promise<void>;
  topUp?(
    terms: PaymentSessionTerms,
    request: ChannelTopUp,
    sign: (amountAtomic: string) => Promise<SessionTopUp>,
    signal: AbortSignal,
  ): Promise<SessionTopUp | undefined>;
}
export interface ChannelTopUp {
  channelId: string;
  targetAtomic: string;
  minimumAtomic: bigint;
}
export interface BatchSellerBackend {
  inspect(): Promise<BatchStoredSession | undefined>;
  create(terms: PaymentSessionTerms, payload?: string): Promise<SessionSeller>;
  renew?(
    expectedChannelId: string,
    terms: PaymentSessionTerms,
    payload: string,
    hints?: OpeningHints,
  ): Promise<void>;
}

export interface BatchRequestBlocks {
  questionDigest?: string;
  baseAtomic: string;
  accepted: SessionBlockIntent | null;
  pending: {
    intent: SessionBlockIntent;
    voucher: SessionVoucher | null;
  } | null;
}

export interface BatchPaths {
  paymentRoot?: string;
  directory: string;
  state: string;
  lock: string;
  scan: string;
}
export interface BatchHint {
  blockhash: string;
  lastValidBlockHeight: string;
  slot: string;
}
export interface FoldedQuestions {
  count: number;
  atomic: string;
  rows: string;
}
export interface BatchArchive {
  spentAtomic: string;
  questions: string[];
  unsure?: true;
}
export interface BatchTopUps {
  depositedAtomic: string;
  sent: number;
  sentAt: number;
  inFlight?: {
    amountAtomic: string;
    transaction: string;
    lastValidBlockHeight: string;
    landed?: true;
  };
}
export interface ChannelDeposit {
  open: boolean;
  depositAtomic: string;
  blockHeight: bigint;
}
interface BatchFinancialRecord {
  terms: PaymentSessionTerms;
  channelId: string;
  state: SessionState;
  hints: BatchHint | null;
  salt: string;
  opening: BatchDepositPayload | null;
  cumulativeAtomic: string;
  voucher: SessionVoucher | null;
  requests: Record<
    string,
    SessionRequest & { bill: SessionBill | null; accepted: boolean }
  >;
  releasedRequests?: Record<string, string>;
  folded?: FoldedQuestions;
  topUps?: BatchTopUps;
  lastActivity: number;
  closing: BatchFacilitatorPayload | null;
  settlement: SessionSettlement | null;
  pending: Record<string, string>;
  blocks?: Record<string, BatchRequestBlocks>;
  // A seller opening whose deposit was never funded was released: no channel, no obligation, no slot.
  released?: true;
}
export interface BatchGeneration extends BatchFinancialRecord {
  version: typeof PAYMENT_SESSION.version | typeof BATCH_BLOCK_STATE.version;
  retired?: true;
}
export interface BatchRecord extends BatchFinancialRecord {
  version: BatchGeneration['version'] | typeof BATCH_RENEWAL_STATE.version;
  history?: BatchGeneration[];
  archive?: BatchArchive;
}
export type AwaitedQuestions = () => readonly string[] | undefined;
export interface BatchCommonOptions {
  terms: PaymentSessionTerms;
  paths: BatchPaths;
  now: () => number;
  awaited?: AwaitedQuestions;
}
export interface BatchBuyerOptions extends BatchCommonOptions {
  payer: TransactionPartialSigner & MessagePartialSigner;
  openingStatus?: (
    store: import('./batch-session-store').BatchStore,
    signal: AbortSignal,
  ) => ReturnType<NonNullable<SessionBuyer['openingRecovery']>['status']>;
  hints: () => Promise<BatchHint>;
  chainDeposit?: (
    channelId: string,
    signal: AbortSignal,
  ) => Promise<ChannelDeposit | undefined>;
}
export interface BatchFacilitator {
  verify(
    payload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<VerifyResponse>;
  settle(
    payload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<SettleResponse>;
  topUp?: BatchFacilitator['settle'];
}
export interface BatchSellerOptions extends BatchCommonOptions {
  authorizer: MessagePartialSigner;
  // Own SDK facilitator, with durable pending operations supplied through the construction port.
  facilitator: (
    pending: {
      get(key: string): Promise<string | undefined>;
      set(key: string, value: string): Promise<void>;
      delete(key: string): Promise<void>;
      setIfAbsent(key: string, value: string): Promise<boolean>;
      deleteIfEquals(key: string, value: string): Promise<boolean>;
    },
    channel: { channelId: string; config: BatchChannelConfig } | undefined,
  ) => Promise<BatchFacilitator>;
  // Trusted chain observation, not the remote buyer's claim or an HTTP success flag.
  observe: (channelId: string) => Promise<SessionSettlement | undefined>;
  // True only for the finalized original opening message plus exact live channel bindings.
  observeOpening: (
    opening: BatchDepositPayload,
    terms: Readonly<PaymentSessionTerms>,
  ) => Promise<boolean>;
  chainStatus: (
    channelId: string,
  ) => Promise<{ status: number; slot: bigint } | undefined>;
  chainDeposit?: (channelId: string) => Promise<string | undefined>;
  // Created for an opening: a released session takes its slot back now, before the opening is stored.
  reclaimReleasedSlot?: boolean;
  verifiedOpening?: BatchDepositPayload;
  openingFunds?: (ended: Promise<unknown>) => Promise<void>;
  idleMs?: number;
  unusedIdleMs?: number;
  minSettlementAtomic?: string;
  pollMs?: number;
  operationMs?: number;
  openingConfirmMs?: number;
}

export interface BatchSellerContext {
  blockExecutions: Set<string>;
  wholeExecutions: Set<string>;
  options: BatchSellerOptions;
  store: import('./batch-session-store').BatchStore;
  requirements: PaymentRequirements;
  facilitator: BatchFacilitator;
  chainReadAt: number;
  chainSlot?: bigint;
  topUp?: Promise<unknown>;
  disposed?: boolean;
  verifiedOpening?: BatchDepositPayload;
}
