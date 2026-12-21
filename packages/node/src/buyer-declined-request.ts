import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import type { BuyerBatchContext } from './batch-buyer-types';
import { UnsentSellerBusyError } from './buyer-paid-error';

type DeclinedCode =
  typeof SESSION_CODES.REQUEST_DECLINED | typeof PAID_EXECUTION_CODES.ENGINE;
export class DeclinedChannelRequest extends BatchChannelError {
  constructor(
    readonly nodeId: string,
    code: DeclinedCode = SESSION_CODES.REQUEST_DECLINED,
  ) {
    super(code);
  }
}
function declinedCode(code: string): DeclinedCode | undefined {
  if (code === PAID_EXECUTION_CODES.ENGINE) return code;
  if (
    code === SESSION_CODES.UNVERIFIED ||
    code === SESSION_CODES.REQUEST_DECLINED
  )
    return SESSION_CODES.REQUEST_DECLINED;
  return undefined;
}
export async function verifyDecline<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  channelId: string,
  signal: AbortSignal,
  failure: unknown,
): Promise<never> {
  const { buyer } = context.options;
  const unavailable =
    failure instanceof BatchClientError &&
    failure.code === SESSION_CODES.UNAVAILABLE;
  if (
    !(
      failure instanceof BatchClientError &&
      failure.remote &&
      failure.sent &&
      (unavailable || declinedCode(failure.code))
    ) ||
    !buyer.releaseDeclined
  )
    throw failure;
  try {
    const result = await context.rpc(
      BATCH_METHODS.SNAPSHOT,
      { channelId },
      signal,
    );
    if (
      !('snapshot' in result) ||
      result.snapshot.state !== SESSION_STATES.OPEN ||
      result.snapshot.channelId !== channelId ||
      result.snapshot.reservedAtomic !== '0' ||
      result.snapshot.cumulativeAtomic !== buyer.snapshot().cumulativeAtomic
    )
      throw failure;
    await buyer.releaseDeclined(channelId, request);
  } catch {
    throw failure;
  }
  if (unavailable) throw new UnsentSellerBusyError(context.terms.sellerNodeId);
  await context.options.onDeclined?.();
  throw new DeclinedChannelRequest(
    context.terms.sellerNodeId,
    declinedCode(failure.code),
  );
}
