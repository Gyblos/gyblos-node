// Private buyer portfolio ports; each slot retains one original session and independently observed refund.
import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import type { openBatchBuyerBackend } from './batch-session-backend';
import type { BatchStoredSession } from './batch-session-state';
import type {
  BatchPaths,
  ChannelTopUp,
  UnconfirmedDeposit,
} from './batch-session-types';

export interface BatchPoolEntry {
  terms: PaymentSessionTerms;
  legacy: boolean;
  ready: boolean;
  requestId: string | null;
  uncertain: boolean;
  refundedAtomic: string;
  priorSpentAtomic?: string;
  stored: BatchStoredSession | undefined;
}
export interface BatchPoolOptions {
  paths: BatchPoolPaths;
  totalDepositAtomic?: string;
  now: () => number;
  fund?(
    terms: PaymentSessionTerms,
    unsignedAtomic: string,
    unconfirmed: readonly UnconfirmedDeposit[],
  ): Promise<void>;
  backend(paths: BatchPaths): Promise<ReturnType<typeof openBatchBuyerBackend>>;
}
export interface PoolTopUp extends ChannelTopUp {
  reservedAtomic: bigint;
}
export interface BatchBuyerPool {
  list(): Promise<BatchPoolEntry[]>;
  get(nodeId: string): Promise<BatchPoolEntry | undefined>;
  allocate(terms: PaymentSessionTerms): Promise<BatchPoolEntry>;
  renew(
    nodeId: string,
    expectedChannelId: string,
    terms: PaymentSessionTerms,
    retire: boolean,
  ): Promise<void>;
  admitRenewal(
    nodeId: string,
    terms: PaymentSessionTerms,
    retire: boolean,
  ): Promise<void>;
  topUp?(
    terms: PaymentSessionTerms,
    request: PoolTopUp,
    sign: (amountAtomic: string) => Promise<SessionTopUp>,
    signal: AbortSignal,
  ): Promise<SessionTopUp | undefined>;
  begin(nodeId: string, requestId: string): Promise<void>;
  resolve(
    nodeId: string,
    unsentRequestId?: string,
    expectedChannelId?: string,
    expectedRequestId?: string | null,
    signal?: AbortSignal,
  ): Promise<boolean>;
  withdrawLegacy(nodeId: string): Promise<boolean>;
  retiredLegacy(nodeId: string): Promise<
    | {
        channelId: string;
        settlement: { chargedAtomic: string; refundedAtomic: string };
      }
    | undefined
  >;
  backend(nodeId: string): Promise<ReturnType<typeof openBatchBuyerBackend>>;
  budget(): Promise<{
    committedAtomic: string;
    availableAtomic: string | null;
  }>;
  availableBalance?(
    terms: PaymentSessionTerms,
    signal: AbortSignal,
  ): Promise<string | null>;
  spendableBalance?(
    terms: PaymentSessionTerms,
    signal: AbortSignal,
  ): Promise<string | null>;
  dispose(): Promise<void>;
}

export interface PoolRow {
  terms: PaymentSessionTerms;
  legacy: boolean;
  ready: boolean;
  replacing?: string;
  requestId: string | null;
  uncertain: boolean;
  refundedAtomic: string;
  priorSpentAtomic?: string;
}
export interface PoolRecord {
  version: number;
  entries: PoolRow[];
}
