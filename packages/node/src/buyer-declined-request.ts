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

import { isBlockBuyer } from './batch-block-ports';
import { closeBatchChannel, finishBatchClose } from './batch-buyer-close';
import { releaseWindowKey } from './batch-buyer-stop';
import type { BuyerBatchContext } from './batch-buyer-types';
import { sellerProof, stoppedWindowRelease } from './batch-seller-proof';
import { rejectUnreached } from './buyer-channel-prepare';
import { releaseWindowDecline } from './buyer-declined-request-window';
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
  const release =
    isBlockBuyer(buyer) &&
    buyer.blockWindow &&
    buyer.usesBlocks() &&
    failure.code !== PAID_EXECUTION_CODES.EXPIRED
      ? releaseWindowKey(context, request)
      : undefined;
  if (buyer.releaseDeclined) {
    try {
      await buyer.releaseDeclined(buyer.snapshot().channelId, request, false);
      await release?.();
    } catch {
      throw failure;
    }
  }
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
      if (proof.requestId !== requestId) return false;
      const { confirmed, held } = await proven(proof);
      return confirmed && !held;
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
async function interruptedWindow<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  failure: unknown,
): Promise<never> {
  const { buyer } = context.options;
  const { channelId } = buyer.snapshot();
  const limit = AbortSignal.any([
    context.lifetime.signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.cutQuestionProofMs),
  ]);
  const release = releaseWindowKey(context, request);
  try {
    const proof =
      buyer.releaseDeclined &&
      (await stoppedWindowRelease(context, { channelId, ...request }, limit));
    if (proof && buyer.releaseDeclined) {
      await releaseWindowDecline(context, request, proof.snapshot, limit);
      await release?.();
    }
  } catch {
    throw failure;
  }
  throw failure;
}

async function releaseRefused<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: SessionRequest,
  signal: AbortSignal,
  failure: BatchClientError,
  {
    busy,
    expired,
    shown,
    window,
    halt,
  }: {
    busy: boolean;
    expired: boolean;
    shown: boolean;
    window: boolean;
    halt?: AbortSignal;
  },
) {
  const { buyer } = context.options;
  const { channelId } = buyer.snapshot();
  const ownChannel = busy && failure.code === SESSION_CODES.BUSY;
  if (window && shown) throw failure;
  let result = await provenSnapshot(context, channelId, signal, halt);
  if (
    window &&
    'snapshot' in result &&
    (result.snapshot.reservedAtomic !== '0' ||
      buyer.snapshot().reservedAtomic !== request.maxAtomic)
  ) {
    const absentRequestId = request.requestId;
    result = await context.rpc(
      BATCH_METHODS.SNAPSHOT,
      { channelId, absentRequestId },
      signal,
    );
    if (
      !('snapshot' in result) ||
      result.absentRequestId !== absentRequestId ||
      (result.releasedDigest !== undefined &&
        result.releasedDigest !== request.requestDigest)
    )
      throw failure;
  }
  if (
    !('snapshot' in result) ||
    result.snapshot.state !== SESSION_STATES.OPEN ||
    result.snapshot.channelId !== channelId ||
    (!window && !busy && result.snapshot.reservedAtomic !== '0') ||
    !buyer.releaseDeclined
  )
    throw failure;
  if (window && !busy && !expired)
    return releaseWindowDecline(context, request, result.snapshot, signal);
  if (result.snapshot.cumulativeAtomic !== buyer.snapshot().cumulativeAtomic)
    throw failure;
  await buyer.releaseDeclined(
    channelId,
    request,
    !busy && !expired,
    window ? result.snapshot : undefined,
  );
  if (
    ownChannel &&
    !window &&
    refusedAgain(buyer, result.snapshot.reservedAtomic !== '0')
  )
    await closeBatchChannel(context, signal).catch(() => undefined);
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
  const halt = context.options.stopping?.(request.requestId)?.halt;
  const window = isBlockBuyer(buyer) && buyer.blockWindow && buyer.usesBlocks();
  if (
    window &&
    !shown &&
    (signal.aborted ||
      halt?.aborted ||
      connectionLost(failure) ||
      (failure instanceof BatchClientError &&
        (failure.code === PAID_EXECUTION_CODES.TIMEOUT ||
          failure.code === PAID_EXECUTION_CODES.CANCELLED)))
  )
    return interruptedWindow(context, request, failure);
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
  if (!refused || (busy || expired ? shown : !declinedCode(failure.code)))
    throw failure;
  try {
    await releaseRefused(context, request, signal, failure, {
      busy,
      expired,
      shown,
      window: !!window,
      halt,
    });
  } catch {
    if (!window && busy && halt?.aborted && !signal.aborted)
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
