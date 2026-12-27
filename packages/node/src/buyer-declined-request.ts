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

import { closeBatchChannel, finishBatchClose } from './batch-buyer-close';
import type { BuyerBatchContext } from './batch-buyer-types';
import { sellerProof } from './batch-seller-proof';
import { rejectUnreached } from './buyer-channel-prepare';
import {
  ExpiredFundedQuoteError,
  openingProgress,
  openingSink,
} from './buyer-opening-retry';
import {
  connectionLost,
  remoteBusy,
  sellerUnreached,
  UnsentSellerBusyError,
} from './buyer-paid-error';
import { growingPause } from './operation';

type CutFailure = Pick<
  BatchClientError,
  'code' | 'sent' | 'remote' | 'unreached'
>;
type DeclinedCode =
  | typeof SESSION_CODES.REQUEST_DECLINED
  | typeof PAID_EXECUTION_CODES.ENGINE
  | typeof PAID_EXECUTION_CODES.UNSUPPORTED;
export class DeclinedChannelRequest extends BatchChannelError {
  constructor(
    readonly nodeId: string,
    code: DeclinedCode = SESSION_CODES.REQUEST_DECLINED,
  ) {
    super(code);
  }
}
export class DeclinedExpiredQuote extends DeclinedChannelRequest {}
export class DeclinedEndedChannel extends DeclinedExpiredQuote {}
export class DeclinedEngineFailure extends DeclinedExpiredQuote {
  constructor(nodeId: string) {
    super(nodeId, PAID_EXECUTION_CODES.ENGINE);
  }
}
export class UnchargedCutError extends BatchClientError {}
export class CutQuestionError extends DeclinedExpiredQuote {
  readonly failure: UnchargedCutError;
  constructor(nodeId: string, { code, sent, remote, unreached }: CutFailure) {
    super(nodeId);
    this.failure = new UnchargedCutError(code, sent, remote, unreached);
  }
}
function declinedCode(code: string): DeclinedCode | undefined {
  if (
    code === PAID_EXECUTION_CODES.ENGINE ||
    code === PAID_EXECUTION_CODES.UNSUPPORTED
  )
    return code;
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
  let lost: AbortSignal | undefined;
  for (;;)
    try {
      return await context.rpc(BATCH_METHODS.SNAPSHOT, { channelId }, signal);
    } catch (error) {
      if (remoteBusy(error)) lost = undefined;
      else if (!connectionLost(error)) throw error;
      else lost ??= AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs);
      if (lost?.aborted) throw error;
      await pause();
    }
}
async function askAgain<Remote extends BatchDestination>(
  { options }: BuyerBatchContext<Remote>,
  requestId: string,
  signal: AbortSignal,
  expired: BatchChannelError,
): Promise<never> {
  await options.onDeclined?.(!signal.aborted);
  await options
    .unsentRelease?.(requestId)?.()
    .catch(() => undefined);
  throw expired;
}
async function verifyUnsent<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  signal: AbortSignal,
  failure: BatchClientError,
): Promise<never> {
  const { buyer } = context.options;
  await buyer
    .releaseDeclined?.(buyer.snapshot().channelId, request, false)
    .catch(() => {
      throw failure;
    });
  if (sellerUnreached(failure))
    await context.options.onDeclined?.(!signal.aborted);
  rejectUnreached(context.terms.sellerNodeId, failure);
  if (failure.code !== PAID_EXECUTION_CODES.EXPIRED) throw failure;
  return askAgain(
    context,
    request.requestId,
    signal,
    new ExpiredFundedQuoteError(failure.code),
  );
}
async function verifyEnded<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  requestId: string,
  signal: AbortSignal,
  failure: BatchClientError,
  baseAtomic: string,
): Promise<never> {
  const settled = await openingProgress(
    openingSink(context.options.onOpeningProgress, requestId),
  )
    .during(() => finishBatchClose(context, signal))
    .catch(() => undefined);
  if (settled?.chargedAtomic !== baseAtomic) throw failure;
  return askAgain(
    context,
    requestId,
    signal,
    new DeclinedEndedChannel(context.terms.sellerNodeId),
  );
}
async function verifyCut<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  { requestId }: SessionRequest,
  signal: AbortSignal,
  failure: BatchClientError,
): Promise<never> {
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.cutQuestionProofMs),
  ]);
  const proven = sellerProof(context, limit);
  const released = await context.options.buyer
    .releaseAbandoned?.(async (proof) => {
      const { confirmed, held } = await proven(proof);
      return proof.requestId === requestId && confirmed && !held;
    })
    .catch(() => false);
  if (!released) throw failure;
  return askAgain(
    context,
    requestId,
    signal,
    new CutQuestionError(context.terms.sellerNodeId, failure),
  );
}
export async function verifyDecline<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  signal: AbortSignal,
  failure: unknown,
  shown: boolean,
  baseAtomic: string,
): Promise<never> {
  if (failure instanceof BatchClientError && !failure.remote && !failure.sent)
    return verifyUnsent(context, request, signal, failure);
  const { buyer } = context.options;
  const { channelId } = buyer.snapshot();
  const halt = context.options.stopping?.(request.requestId)?.halt;
  if (connectionLost(failure) && !shown && !signal.aborted && !halt?.aborted)
    return verifyCut(context, request, signal, failure);
  const refused =
    failure instanceof BatchClientError && failure.remote && failure.sent;
  const busy = refused && remoteBusy(failure);
  const expired = refused && failure.code === PAID_EXECUTION_CODES.EXPIRED;
  if (
    refused &&
    !shown &&
    (failure.code === SESSION_CODES.LIMIT ||
      failure.code === SESSION_CODES.CLOSED) &&
    baseAtomic !== '0' &&
    buyer.snapshot().cumulativeAtomic === baseAtomic
  )
    return verifyEnded(context, request.requestId, signal, failure, baseAtomic);
  const ownChannel = busy && failure.code === SESSION_CODES.BUSY;
  if (
    !refused ||
    (busy || expired ? shown : !declinedCode(failure.code)) ||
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
    await buyer.releaseDeclined(channelId, request, !busy && !expired);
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
  const { sellerNodeId } = context.terms;
  const unanswered =
    failure.code === PAID_EXECUTION_CODES.ENGINE &&
    !shown &&
    buyer.snapshot().cumulativeAtomic === baseAtomic;
  if ((expired || unanswered) && !halt?.aborted)
    return askAgain(
      context,
      request.requestId,
      signal,
      unanswered
        ? new DeclinedEngineFailure(sellerNodeId)
        : new DeclinedExpiredQuote(sellerNodeId),
    );
  const waits = busy && !halt?.aborted;
  await context.options.onDeclined?.(waits);
  if (waits) throw new UnsentSellerBusyError(sellerNodeId, true);
  throw new DeclinedChannelRequest(sellerNodeId, declinedCode(failure.code));
}
