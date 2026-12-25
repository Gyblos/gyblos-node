// Parses public session approval metadata; approval never asserts an on-chain charge or refund.
import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  sessionFail,
  type PaymentSessionTerms,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

interface SessionContinuation {
  depositAtomic: string;
  sellerNodeId: string;
}
export interface SessionApproval {
  continuation?: SessionContinuation;
  approvedAtomic: string;
  cumulativeAtomic: string;
  depositAtomic: string;
}
function sessionContinuation(value: unknown): SessionContinuation {
  try {
    const row = controlObject(value, ['depositAtomic', 'sellerNodeId']);
    if (
      typeof row.sellerNodeId !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row.sellerNodeId)
    )
      return sessionFail();
    return {
      depositAtomic: controlAtomic(row.depositAtomic),
      sellerNodeId: row.sellerNodeId,
    };
  } catch {
    return sessionFail();
  }
}
export function sessionApproval(value: unknown): SessionApproval {
  try {
    const input = controlObject(value, [
      'approvedAtomic',
      'cumulativeAtomic',
      'depositAtomic',
      ...(value &&
      typeof value === 'object' &&
      Object.hasOwn(value, 'continuation')
        ? ['continuation']
        : []),
    ]);
    const result = {
      approvedAtomic: controlAtomic(input.approvedAtomic),
      cumulativeAtomic: controlAtomic(input.cumulativeAtomic),
      depositAtomic: controlAtomic(input.depositAtomic),
      ...(input.continuation !== undefined && {
        continuation: sessionContinuation(input.continuation),
      }),
    };
    if (
      BigInt(result.approvedAtomic) > BigInt(result.cumulativeAtomic) ||
      BigInt(result.cumulativeAtomic) > BigInt(result.depositAtomic) ||
      result.depositAtomic === '0'
    )
      return sessionFail();
    return result;
  } catch {
    return sessionFail();
  }
}

export const channelDeposit = (
  terms: Pick<PaymentSessionTerms, 'depositAtomic'>,
  buyer: Pick<SessionBuyer, 'depositAtomic'>,
) => buyer.depositAtomic?.() ?? terms.depositAtomic;
