// Buyer host dependencies: verified selection, independent recount and finalized-chain observation.
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { MeteringPorts } from '@gyblos/protocol/engine';
import type {
  PaymentSessionTerms,
  SessionBuyer,
  SessionSettlement,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import type {
  BatchClientOptions,
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from '@gyblos/transport-iroh/batch-client';

import type { KeyExecutionRelease } from './buyer-api-key-state';
import type { OPENING_PROGRESS_PHASES, OverbilledKind } from './constants';
import type { BuyerReceiptEvidence } from './receipt-buyer';

export interface OpeningProgress {
  readonly requestId: string;
  readonly phase: typeof OPENING_PROGRESS_PHASES.OPENING;
  readonly elapsedMs: number;
}

export interface BuyerStopping {
  halt: AbortSignal;
  cut?(): void;
}
interface BuyerBatchSessionOptionsBase<Remote extends BatchDestination> {
  openingQuote?: SignedOfferV2;
  settleInterrupted?: boolean;
  diagnostics?: DiagnosticSink;
  credentialId?(requestId: string): string | undefined;
  stopping?(requestId: string): BuyerStopping | undefined;
  financialPermission?<T>(run: () => Promise<T>): Promise<T>;
  unsentRelease?(
    requestId: string,
  ): ((expected?: KeyExecutionRelease) => Promise<void>) | undefined;
  onDeclined?(askedAgain: boolean): Promise<void>;
  onUndelivered?(nodeId: string): void;
  onOverbilled?(nodeId: string, kind: OverbilledKind): void;
  onOpeningProgress?(progress: OpeningProgress): void;
  beforeInference?(
    requestId: string,
    ref: import('./desktop-opening').DesktopRequestBinding,
    executionDigest: string,
  ): Promise<void>;
  preparation?: import('./buyer-channel-prepare').PreparedChannel;
  receipt?: (
    evidence: BuyerReceiptEvidence,
    quote: SignedOfferV2,
  ) => Promise<void> | void;
  buyer: SessionBuyer;
  terms: Readonly<PaymentSessionTerms>;
  endpoint: BatchEndpoint<Remote>;
  destination: BatchTarget<Remote>;
  now: () => number;
  transport?: BatchClientOptions;
  // Fail closed on prior unresolved payments; the active authorized session is tracked by its own journal.
  unresolved: () => Promise<boolean>;
  // Existing discovery/catalog/request/budget and independent 8004/manual-override verification.
  verify: (quote: SignedOfferV2, signal: AbortSignal) => Promise<void>;
  // Must prove finalized transaction and amounts independently, never from the seller's reply alone.
  observe: (
    channelId: string,
    signal?: AbortSignal,
  ) => Promise<SessionSettlement | undefined>;
}
export type BuyerBatchSessionOptions<Remote extends BatchDestination> =
  BuyerBatchSessionOptionsBase<Remote> & MeteringPorts;

export interface BuyerBatchContext<Remote extends BatchDestination> {
  blockMode: boolean;
  options: BuyerBatchSessionOptions<Remote>;
  terms: Readonly<PaymentSessionTerms>;
  client: ReturnType<
    typeof import('@gyblos/transport-iroh/batch-client').createBatchChannelClient<Remote>
  >;
  active: boolean;
  completion?: Promise<void>;
  lanes?: Set<BuyerBatchContext<Remote>>;
  closeInterrupted(): Promise<void>;
  lifetime: AbortController;
  // Every client this channel opened, to close and settle together.
  clients: () => BuyerBatchContext<Remote>['client'][];
  // The same channel over the whole-response protocol: itself unless it checkpoints.
  wholeResponse: () => BuyerBatchContext<Remote>;
  rpc: (
    method: import('@gyblos/protocol/batch-channel').BatchMethod,
    params: unknown,
    signal?: AbortSignal,
    onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
    blocks?: import('@gyblos/transport-iroh/batch-client').BatchBlockClient,
    deadlineMs?: number,
  ) => Promise<import('@gyblos/protocol/batch-channel').BatchChannelResult>;
  approve: (
    bill: import('@gyblos/protocol/payment-session').SessionBill,
    voucher: import('@gyblos/protocol/payment-session').SessionVoucher,
    signal: AbortSignal,
  ) => Promise<void>;
}
