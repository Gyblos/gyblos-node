import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionBuyer,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { closeBatchChannel } from './batch-buyer-close';
import type { BuyerBatchContext } from './batch-buyer-types';
import { rejectUnreached } from './buyer-channel-prepare';
import { remoteBusy, UnsentSellerBusyError } from './buyer-paid-error';
import { growingPause } from './operation';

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
    code === SESSION_CODES.UNAVAILABLE ||
    code === SESSION_CODES.REQUEST_DECLINED
  )
    return SESSION_CODES.REQUEST_DECLINED;
  return undefined;
}
const emptyRefusals = new WeakMap<object, string>();
function refusedAgain(buyer: SessionBuyer, held: boolean) {
  const { channelId, cumulativeAtomic } = buyer.snapshot();
  const refusal = `${channelId}:${cumulativeAtomic}`;
  const again = held || emptyRefusals.get(buyer) === refusal;
  if (again) emptyRefusals.delete(buyer);
  else emptyRefusals.set(buyer, refusal);
  return again;
}
async function provenSnapshot<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  channelId: string,
  signal: AbortSignal,
  halt: AbortSignal | undefined,
) {
  const pause = growingPause(
    BATCH_SESSION_DEFAULTS.busyResendMs,
    BATCH_SESSION_DEFAULTS.busyResendMaxMs,
    halt ? AbortSignal.any([signal, halt]) : signal,
  );
  for (;;)
    try {
      return await context.rpc(BATCH_METHODS.SNAPSHOT, { channelId }, signal);
    } catch (error) {
      if (!remoteBusy(error)) throw error;
      await pause();
    }
}
export async function verifyDecline<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  signal: AbortSignal,
  failure: unknown,
  shown: boolean,
): Promise<never> {
  const { buyer } = context.options;
  rejectUnreached(context.terms.sellerNodeId, failure);
  const { channelId } = buyer.snapshot();
  const halt = context.options.stopping?.(request.requestId)?.halt;
  const refused =
    failure instanceof BatchClientError && failure.remote && failure.sent;
  const busy = refused && remoteBusy(failure);
  const ownChannel = busy && failure.code === SESSION_CODES.BUSY;
  if (
    !refused ||
    (busy ? shown : !declinedCode(failure.code)) ||
    !buyer.releaseDeclined
  )
    throw failure;
  try {
    const result = await provenSnapshot(context, channelId, signal, halt);
    if (
      !('snapshot' in result) ||
      result.snapshot.state !== SESSION_STATES.OPEN ||
      result.snapshot.channelId !== channelId ||
      (!busy && result.snapshot.reservedAtomic !== '0') ||
      result.snapshot.cumulativeAtomic !== buyer.snapshot().cumulativeAtomic
    )
      throw failure;
    await buyer.releaseDeclined(channelId, request);
    if (
      ownChannel &&
      refusedAgain(buyer, result.snapshot.reservedAtomic !== '0')
    )
      await closeBatchChannel(context, signal).catch(() => undefined);
  } catch {
    if (busy && halt?.aborted && !signal.aborted)
      throw new DeclinedChannelRequest(context.terms.sellerNodeId);
    throw failure;
  }
  await context.options.onDeclined?.();
  if (busy && !halt?.aborted)
    throw new UnsentSellerBusyError(context.terms.sellerNodeId, true);
  throw new DeclinedChannelRequest(
    context.terms.sellerNodeId,
    declinedCode(failure.code),
  );
}
