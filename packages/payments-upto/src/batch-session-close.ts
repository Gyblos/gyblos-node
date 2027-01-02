import { signCloseAuthorization } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { requireSettlementResponse } from './batch-sdk-diagnostics';
import { highestVoucher } from './batch-seller-channels';
import { confirmedDeposit } from './batch-session-deposit';
import {
  releaseNeverLanded,
  sentDeposits,
  unusedOpening,
} from './batch-session-opening-release';
import { requestLimitReached } from './batch-session-released-requests';
import type { serial } from './batch-session-store';
import type { BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { settledForGood } from './channel-account';
import { holdsFunds } from './channel-reconcile-evidence-reuse';
import { acceptClosedSettlement } from './channel-reconcile-settlement';
import {
  SELLER_CHAIN_STALE,
  SELLER_FINISHED,
  SELLER_SETTLED,
} from './constants';

async function closingVoucher({ options, store }: BatchSellerContext) {
  const { channelId, voucher } = store.read();
  if (!voucher) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const other = await options.channels?.signed(channelId);
  return highestVoucher([voucher, other], channelId) ?? voucher;
}
async function prepareClose(
  context: BatchSellerContext,
  closing: boolean,
  voucher: SessionVoucher,
) {
  const { options, store, requirements } = context;
  const previous = store.read();
  if (!previous.opening) sessionFail(SESSION_CODES.UNAVAILABLE);
  await store.update((state) => {
    state.state = SESSION_STATES.CLOSING;
  });
  const seconds = Math.floor(
    options.now() / BATCH_SESSION_DEFAULTS.millisecondsPerSecond,
  );
  if (
    previous.closing &&
    previous.closing.type === (closing ? 'seal' : 'refund') &&
    previous.closing.voucher?.maxClaimableAmount ===
      voucher.maxClaimableAmount &&
    (previous.closing.closeAuthorization?.validBefore ?? 0) > seconds
  )
    return;
  const closeAuthorization = await waitBatch(
    signCloseAuthorization(options.authorizer, {
      channelId: previous.channelId,
      feePayer: options.terms.feePayer,
      maxClaimableAmount: BigInt(voucher.maxClaimableAmount),
      network: requirements.network,
      validBefore: seconds + requirements.maxTimeoutSeconds,
      voucherExpiresAt: BigInt(voucher.expiresAt),
    }),
    options.operationMs,
  );
  await store.update((state) => {
    state.closing = closing
      ? {
          type: 'seal',
          channelId: previous.channelId,
          channelConfig: previous.opening!.channelConfig,
          voucher,
          closeAuthorization,
        }
      : {
          type: 'refund',
          channelConfig: previous.opening!.channelConfig,
          voucher,
          closeAuthorization,
        };
  });
}
export async function observeBatchSettlement(context: BatchSellerContext) {
  const record = context.store.read();
  if (record.settlement) return record.settlement;
  if (!record.channelId) return undefined;
  const proof = await waitBatch(
    context.options.observe(record.channelId),
    context.options.operationMs,
  );
  return proof ? acceptClosedSettlement(context.store, proof, true) : undefined;
}
async function closeSettled(context: BatchSellerContext, signed: string) {
  const { facilitator, options, requirements, store } = context;
  const { channelId, cumulativeAtomic } = store.read();
  const total = `${requirements.network}:${channelId}:${cumulativeAtomic}`;
  const closed = await waitBatch(
    facilitator.closeSettled(channelId, signed, {
      settled: (atomic) =>
        store.pending.set(`${SELLER_SETTLED}:${total}`, String(atomic)),
      sending: (transaction) =>
        store.pending.set(`${SELLER_FINISHED}:${total}`, transaction),
    }),
    options.operationMs,
  );
  if (!closed) return undefined;
  return {
    settlement: closed.transaction
      ? await observeBatchSettlement(context)
      : undefined,
  };
}
async function ownsChannel(context: BatchSellerContext) {
  const { options, store } = context;
  const { cumulativeAtomic, opening } = store.read();
  if (!opening || BigInt(cumulativeAtomic) > 0n) return true;
  context.ownsChannel ||= await waitBatch(
    options.observeOpening(opening, options.terms, true),
    options.operationMs,
  );
  return context.ownsChannel;
}
async function closeWithoutVoucher(
  context: BatchSellerContext,
  settled: bigint,
  signed: string,
  ended: boolean,
) {
  const paid = settled > 0n && settled >= BigInt(signed);
  if (!ended && !paid) return undefined;
  const closed = await closeSettled(context, signed);
  if (closed?.settlement) return closed.settlement;
  return closed && (ended || settled > BigInt(signed))
    ? sessionFail(SESSION_CODES.UNVERIFIED)
    : undefined;
}
async function closeWithVoucher(
  context: BatchSellerContext,
  closing: boolean,
  voucher: SessionVoucher,
) {
  const { options, store, facilitator, requirements } = context;
  await prepareClose(context, closing, voucher);
  const frozen = store.read();
  if (!frozen.closing) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const response = await waitBatch(
    facilitator.settle(
      { x402Version: 2, accepted: requirements, payload: frozen.closing },
      requirements,
    ),
    options.operationMs,
  );
  const observed = await waitBatch(
    options.observe(frozen.channelId),
    options.operationMs,
  );
  if (observed) return acceptClosedSettlement(store, observed, true);
  requireSettlementResponse(response, requirements.network);
  return sessionFail(SESSION_CODES.UNVERIFIED);
}
export async function closeBatch(
  context: BatchSellerContext,
  requested = false,
) {
  const { options, store } = context;
  const previous = store.read();
  if (previous.settlement) return previous.settlement;
  if (
    requested &&
    previous.maxInFlight &&
    previous.state === SESSION_STATES.OPEN &&
    Object.values(previous.requests).some((row) => !row.accepted) &&
    (!previous.blocks ||
      context.blockExecutions.size ||
      context.wholeExecutions.size)
  )
    sessionFail(SESSION_CODES.BUSY);
  if (!(await ownsChannel(context))) {
    const ended = await observeBatchSettlement(context);
    return ended ?? sessionFail(SESSION_CODES.UNVERIFIED);
  }
  await store.update((state) => {
    state.state = SESSION_STATES.CLOSING;
  });
  const voucher = await closingVoucher(context);
  const found = await waitBatch(
    options.chainStatus(previous.channelId),
    options.operationMs,
  );
  if (!found || !holdsFunds(found.status)) {
    const known = await waitBatch(
      options.observe(previous.channelId),
      options.operationMs,
    );
    if (known) return acceptClosedSettlement(store, known, true);
    return closeWithVoucher(context, false, voucher);
  }
  const closing = found.status === UPTO_CHANNEL_ACCOUNT.statuses.CLOSING;
  const ended = settledForGood(found, options.now());
  const finish = (final: boolean) =>
    closeWithoutVoucher(
      context,
      found.settled,
      voucher.maxClaimableAmount,
      final,
    );
  const finished = await finish(ended && !closing);
  if (finished) return finished;
  try {
    return await closeWithVoucher(context, closing, voucher);
  } catch (error) {
    const late = ended && closing ? await finish(true) : undefined;
    if (late) return late;
    throw error;
  }
}
export function requireRecentChainRead(context: BatchSellerContext) {
  const { channels } = context.options;
  if (channels?.contested(context.store.read().channelId))
    sessionFail(SESSION_CODES.CLOSED);
  if (
    context.options.now() - context.chainReadAt >
    BATCH_SESSION_DEFAULTS.chainStaleMs
  )
    throw Object.defineProperty(
      new PaymentSessionError(SESSION_CODES.UNAVAILABLE),
      SELLER_CHAIN_STALE,
      { value: true },
    );
}
export async function requireServable(context: BatchSellerContext) {
  requireRecentChainRead(context);
  if (!(await ownsChannel(context))) sessionFail(SESSION_CODES.UNVERIFIED);
}
export function sellerPolls(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
  failed: () => void,
) {
  const polls = new Set<Promise<unknown>>();
  const tick = async () => {
    let unproven: { error: unknown } | undefined;
    const dead = await neverLanded(context).catch((error: unknown) => {
      unproven = { error };
      return undefined;
    });
    if (
      dead &&
      (await exclusive(
        async () =>
          context.ownsChannel !== true &&
          releaseNeverLanded(context.store, dead),
      ))
    )
      return undefined;
    const ended = await readEnded(context);
    const settled = await exclusive(() => tickBatch(context, ended));
    if (unproven && !settled) throw unproven.error;
    return settled;
  };
  const timer = setInterval(() => {
    const poll = tick().catch(failed);
    polls.add(poll);
    void poll.finally(() => polls.delete(poll));
  }, context.options.pollMs ?? BATCH_SESSION_DEFAULTS.pollMs);
  timer.unref();
  return {
    tick,
    async stop() {
      clearInterval(timer);
      await Promise.all(polls);
    },
  };
}
async function neverLanded({
  options,
  store,
  ownsChannel,
}: BatchSellerContext) {
  const record = store.read();
  if (
    !record.opening ||
    !unusedOpening(record) ||
    (record.state === SESSION_STATES.OPEN && ownsChannel !== false)
  )
    return undefined;
  const dead = await waitBatch(
    options.openingNeverLanded(record.opening, sentDeposits(record)),
    options.operationMs,
  );
  return dead ? record.opening : undefined;
}
async function readEnded(context: BatchSellerContext) {
  const { options, store } = context;
  const state = store.read();
  if (!state.opening || state.state === SESSION_STATES.CLOSED) return undefined;
  const readAt = options.now();
  const found = await waitBatch(
    options.chainStatus(state.channelId),
    options.operationMs,
  );
  if (!found)
    return (await waitBatch(
      options.observe(state.channelId),
      options.operationMs,
    ))
      ? state.channelId
      : undefined;
  if (found.status !== UPTO_CHANNEL_ACCOUNT.statuses.OPEN)
    return state.channelId;
  if (context.chainSlot !== undefined && found.slot <= context.chainSlot) {
    if (readAt - context.chainReadAt > BATCH_SESSION_DEFAULTS.chainStaleMs)
      context.chainSlot = found.slot;
    return undefined;
  }
  context.chainSlot = found.slot;
  context.chainReadAt = readAt;
  return undefined;
}
async function tickBatch(
  context: BatchSellerContext,
  endedChannel: string | undefined,
) {
  const { options, store } = context;
  const state = store.read();
  if (!state.opening || state.state === SESSION_STATES.CLOSED) return undefined;
  const sinceActivity = options.now() - state.lastActivity;
  const idle =
    !context.topUp &&
    sinceActivity >= (options.idleMs ?? BATCH_SESSION_DEFAULTS.idleMs);
  const requests = Object.values(state.requests);
  const retained =
    requests.length + Object.keys(state.releasedRequests ?? {}).length;
  const unusedOpen =
    state.state === SESSION_STATES.OPEN &&
    retained === 0 &&
    BigInt(state.cumulativeAtomic) === 0n;
  const unusedIdle =
    sinceActivity >=
    (options.unusedIdleMs ?? BATCH_SESSION_DEFAULTS.unusedIdleMs);
  const unsigned = requests.some(
    (request) =>
      !request.accepted &&
      (request.bill !== null || !!state.blocks?.[request.requestId]),
  );
  const generating = requests.some(
    (request) =>
      !request.accepted &&
      (state.blocks?.[request.requestId]
        ? context.blockExecutions.has(request.requestId)
        : request.bill === null),
  );
  const threshold = BigInt(
    options.minSettlementAtomic ?? BATCH_SESSION_DEFAULTS.minSettlementAtomic,
  );
  if (
    state.state === SESSION_STATES.CLOSING ||
    options.now() >= options.terms.expiresAt ||
    (!context.topUp &&
      BigInt(state.cumulativeAtomic) >= BigInt(confirmedDeposit(state))) ||
    (requestLimitReached(state) && !generating && !unsigned) ||
    endedChannel === state.channelId ||
    (state.state === SESSION_STATES.OPEN &&
      options.channels?.contested(state.channelId)) ||
    (unusedOpen
      ? unusedIdle
      : idle &&
        (!state.maxInFlight || !unsigned) &&
        !generating &&
        ((state.state === SESSION_STATES.OPEN && requests.length === 0) ||
          unsigned ||
          BigInt(state.cumulativeAtomic) >= threshold))
  )
    return closeBatch(context);
  return undefined;
}
