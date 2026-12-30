import { BUYER_KEY_CODES, buyerKeyFail } from '@gyblos/protocol/buyer-api-keys';
import type { ExecutionResult } from '@gyblos/protocol/free-execution';
import type {
  SessionBill,
  SessionRequest,
} from '@gyblos/protocol/payment-session';

import type { BuyerKeyState, KeyExecutionRelease } from './buyer-api-key-state';
import type { PaidUndeliveredError } from './buyer-paid-error';
import type { SessionApproval } from './session-accounting';

type VerifiedTerminal = Pick<ExecutionResult, 'finishReason' | 'usage'>;
interface DeliveredApproval extends KeyExecutionRelease, VerifiedTerminal {
  requestDigest: string;
  session: SessionApproval;
}
export interface ManagedDeliveryFailure {
  failure: PaidUndeliveredError;
  requestId: string;
  bindingDigest: string;
}

const approvals = new WeakMap<PaidUndeliveredError, DeliveredApproval>();

export function trackDelivery(
  keyId: string | undefined,
  requestDigest: string,
  pending: SessionRequest,
) {
  let terminal: VerifiedTerminal | undefined;
  let delivering = false;
  return {
    verified(
      finishReason: VerifiedTerminal['finishReason'],
      usage: VerifiedTerminal['usage'],
    ) {
      if (keyId) terminal = { finishReason, usage };
    },
    start() {
      delivering = true;
    },
    failed(failure: PaidUndeliveredError, bill: SessionBill) {
      if (
        !failure.revealed ||
        !delivering ||
        !terminal ||
        !keyId ||
        bill.requestId !== pending.requestId ||
        bill.requestDigest !== pending.requestDigest ||
        bill.maxAtomic !== pending.maxAtomic ||
        bill.chargedAtomic !== failure.approval.approvedAtomic ||
        bill.cumulativeAtomic !== failure.approval.cumulativeAtomic
      )
        return;
      approvals.set(failure, {
        ...terminal,
        keyId,
        requestId: pending.requestId,
        requestDigest,
        executionDigest: pending.requestDigest,
        maxAtomic: pending.maxAtomic,
        sellerNodeId: failure.nodeId,
        session: { ...failure.approval },
      });
    },
  };
}

export function takeDeliveredApproval(
  pending: BuyerKeyState['pending'][number],
  { failure, requestId, bindingDigest }: ManagedDeliveryFailure,
) {
  const proof = approvals.get(failure);
  approvals.delete(failure);
  if (
    !proof ||
    pending.managedRequestId !== requestId ||
    pending.keyId !== proof.keyId ||
    pending.sellerNodeId !== proof.sellerNodeId ||
    pending.requestId !== proof.requestId ||
    pending.requestDigest !== proof.requestDigest ||
    pending.executionDigest !== proof.executionDigest ||
    pending.maxAtomic !== proof.maxAtomic
  )
    return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  const { session, usage, finishReason } = proof;
  return { session, usage, finishReason, bindingDigest };
}
