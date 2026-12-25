// Freezes the highest buyer voucher before autonomous seller close; retries never change that total.
import { signCloseAuthorization } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { requireSettlementResponse } from './batch-sdk-diagnostics';
import {
  earlierLimitReached,
  requestLimitReached,
} from './batch-session-released-requests';
import type { serial } from './batch-session-store';
import type { BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { acceptClosedSettlement } from './channel-reconcile-settlement';
import { SELLER_CHAIN_STALE } from './constants';

async function prepareClose(context: BatchSellerContext) {
  const { options, store, requirements } = context;
  const previous = store.read();
  if (!previous.opening || !previous.voucher)
    sessionFail(SESSION_CODES.UNAVAILABLE);
  await store.update((state) => {
    state.state = SESSION_STATES.CLOSING;
  });
  const seconds = Math.floor(
    options.now() / BATCH_SESSION_DEFAULTS.millisecondsPerSecond,
  );
  const found = await waitBatch(
    options.chainStatus(previous.channelId),
    options.operationMs,
  );
  const closing = found?.status === UPTO_CHANNEL_ACCOUNT.statuses.CLOSING;
  if (
    previous.closing &&
    previous.closing.type === (closing ? 'seal' : 'refund') &&
    (previous.closing.closeAuthorization?.validBefore ?? 0) > seconds
  )
    return;
  const closeAuthorization = await waitBatch(
    signCloseAuthorization(options.authorizer, {
      channelId: previous.channelId,
      feePayer: options.terms.feePayer,
      maxClaimableAmount: BigInt(previous.cumulativeAtomic),
      network: requirements.network,
      validBefore: seconds + requirements.maxTimeoutSeconds,
      voucherExpiresAt: BigInt(previous.voucher.expiresAt),
    }),
    options.operationMs,
  );
  await store.update((state) => {
    // Renew only the seller's transport authorization. The buyer voucher/amount and pending SDK
    // transaction checkpoints remain unchanged, including when the previous response was lost.
    state.closing = closing
      ? {
          type: 'seal',
          channelId: previous.channelId,
          channelConfig: previous.opening!.channelConfig,
          voucher: previous.voucher!,
          closeAuthorization,
        }
      : {
          type: 'refund',
          channelConfig: previous.opening!.channelConfig,
          voucher: previous.voucher!,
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
export async function closeBatch(context: BatchSellerContext) {
  const { options, store, facilitator, requirements } = context;
  const previous = store.read();
  if (previous.settlement) return previous.settlement;
  await store.update((state) => {
    state.state = SESSION_STATES.CLOSING;
  });
  const known = await waitBatch(
    options.observe(previous.channelId),
    options.operationMs,
  );
  if (known) return acceptClosedSettlement(store, known, true);
  await prepareClose(context);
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
export function requireRecentChainRead(context: BatchSellerContext) {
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
export function sellerPolls(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
  failed: () => void,
) {
  const polls = new Set<Promise<unknown>>();
  const tick = async () => {
    const ended = await readEnded(context);
    return exclusive(() => tickBatch(context, ended));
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
async function readEnded(context: BatchSellerContext) {
  const { options, store } = context;
  const state = store.read();
  if (!state.opening || state.state === SESSION_STATES.CLOSED) return undefined;
  const readAt = options.now();
  const found = await waitBatch(
    options.chainStatus(state.channelId),
    options.operationMs,
  );
  if (!found) return undefined;
  if (found.status !== UPTO_CHANNEL_ACCOUNT.statuses.OPEN)
    return state.channelId;
  if (context.chainSlot !== undefined && found.slot <= context.chainSlot)
    return undefined;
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
    BigInt(state.cumulativeAtomic) >= BigInt(options.terms.depositAtomic) ||
    ((requestLimitReached(state) ||
      (earlierLimitReached(state) &&
        sinceActivity >= BATCH_SESSION_DEFAULTS.fullIdleMs)) &&
      !generating &&
      !unsigned) ||
    endedChannel === state.channelId ||
    (unusedOpen
      ? unusedIdle
      : idle &&
        !generating &&
        ((state.state === SESSION_STATES.OPEN && requests.length === 0) ||
          unsigned ||
          BigInt(state.cumulativeAtomic) >= threshold))
  )
    return closeBatch(context);
  return undefined;
}
