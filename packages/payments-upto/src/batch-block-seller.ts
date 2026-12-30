// Verifies and persists cumulative SDK vouchers before ACK; runtime execution leases never survive a restart.
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionRequest,
  type SessionSeller,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';
import {
  parseSessionBlock,
  SESSION_BLOCK_KINDS,
  type SessionBlockApproval,
  type SessionBlockIntent,
  type SessionBlockSeller,
} from '@gyblos/protocol/session-blocks';

import {
  acknowledgeBlock,
  intentFor,
  prepareBlock,
  progressFor,
  sameBlock,
  stopAtPrefix,
} from './batch-block-operations';
import { billFor, voucherFor } from './batch-session-checks';
import { requireRecentChainRead } from './batch-session-close';
import { planReservation } from './batch-session-common';
import { releaseRequest } from './batch-session-released-requests';
import type { serial } from './batch-session-store';
import type { BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { requireIdleWriter } from './batch-session-window';

export async function resumeSellerBlock(
  context: BatchSellerContext,
  input: SessionBlockApproval,
  peer: string,
) {
  const approval = parseSessionBlock(input);
  const state = context.store.read();
  if (
    approval.kind !== SESSION_BLOCK_KINDS.APPROVAL ||
    approval.channelId !== state.channelId ||
    peer !== context.options.terms.buyerNodeId
  )
    return sessionFail(SESSION_CODES.BINDING);
  const progress = state.blocks?.[approval.requestId];
  const intent = [progress?.pending?.intent, progress?.accepted].find(
    (value) =>
      value &&
      value.index === approval.index &&
      value.digest === approval.blockDigest &&
      value.bill.requestDigest === approval.requestDigest,
  );
  if (!intent) return sessionFail(SESSION_CODES.BINDING);
  await acceptSellerBlock(context, intent, approval.voucher, peer);
  return intent;
}

export async function checkpointSeller(
  context: BatchSellerContext,
  input: SessionBlockIntent,
) {
  const intent = intentFor(input);
  if (!context.blockExecutions.has(intent.bill.requestId))
    return sessionFail(SESSION_CODES.BINDING);
  await prepareBlock(context.store, intent, context.options.now());
}
export async function acceptSellerBlock(
  context: BatchSellerContext,
  input: SessionBlockIntent,
  inputVoucher: SessionVoucher,
  peer: string,
) {
  const { options, store } = context;
  if (peer !== options.terms.buyerNodeId)
    return sessionFail(SESSION_CODES.BINDING);
  const intent = intentFor(input);
  const voucher = voucherFor(inputVoucher);
  const state = store.verifyingBlock(intent, options.now());
  const { progress } = state;
  const duplicate = sameBlock(progress.accepted, intent);
  if (!duplicate && !sameBlock(progress.pending?.intent ?? null, intent))
    return sessionFail(SESSION_CODES.BINDING);
  if (
    voucher.channelId !== state.channelId ||
    voucher.maxClaimableAmount !== intent.bill.cumulativeAtomic
  )
    return sessionFail(SESSION_CODES.BINDING);
  if (!state.channelConfig) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const amount = state.maxInFlight
    ? String(
        BigInt(intent.bill.chargedAtomic) -
          BigInt(progress.accepted?.bill.chargedAtomic ?? '0'),
      )
    : intent.bill.chargedAtomic;
  const requirements = { ...context.requirements, amount };
  const verdict = await waitBatch(
    context.facilitator.verify(
      {
        x402Version: 2,
        accepted: requirements,
        payload: {
          type: 'voucher',
          channelConfig: state.channelConfig,
          voucher,
        },
      },
      requirements,
    ),
    options.operationMs,
  );
  if (!verdict.isValid || verdict.payer !== options.terms.buyer)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (duplicate) return;
  await store.updateBlock(intent.bill.requestId, (record) => {
    const current = progressFor(record, intent);
    if (!sameBlock(current.pending?.intent ?? null, intent))
      return sessionFail(SESSION_CODES.BINDING);
    record.voucher = voucher;
    record.cumulativeAtomic = intent.bill.cumulativeAtomic;
    acknowledgeBlock(
      record,
      intent,
      options.now(),
      !context.blockExecutions.has(intent.bill.requestId),
      store.awaited,
    );
  });
  if (intent.terminal) context.blockExecutions.delete(intent.bill.requestId);
}

export function sellerReservations(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
  verify: (context: BatchSellerContext, peer: string) => Promise<void>,
): Pick<SessionBlockSeller, 'reserveBlocks' | 'reserve'> {
  const { store, options, blockExecutions, wholeExecutions } = context;
  async function single(
    request: SessionRequest,
    peer: string,
    blocks: boolean,
  ) {
    await verify(context, peer);
    const row = planSellerReservation(context, request, blocks);
    await store.update(row.change);
    const result = row.grant();
    if (result.fresh)
      (blocks ? blockExecutions : wholeExecutions).add(
        result.request.requestId,
      );
    return result;
  }
  return {
    reserveBlocks: (request, peer) =>
      options.maxInFlight && options.maxInFlight > 1
        ? exclusive.reserve(store, {
            verify: () => verify(context, peer),
            plan: (admitted) => {
              requireRecentChainRead(context);
              return planSellerReservation(context, request, true, admitted);
            },
            executions: blockExecutions,
          })
        : exclusive(() => single(request, peer, true), true),
    reserve: (request, peer) =>
      exclusive(async () => {
        await single(request, peer, false);
      }),
  };
}

function planSellerReservation(
  { store, options, blockExecutions, wholeExecutions }: BatchSellerContext,
  next: SessionRequest,
  blocks: boolean,
  admitted?: ReadonlySet<string>,
) {
  return planReservation(
    store,
    next,
    options.now(),
    blocks,
    undefined,
    (state) => {
      if (state.maxInFlight) {
        if (
          Object.values(state.requests).some(
            (request) =>
              !request.accepted &&
              !admitted?.has(request.requestId) &&
              !(blocks ? blockExecutions : wholeExecutions).has(
                request.requestId,
              ),
          )
        )
          sessionFail(SESSION_CODES.BUSY);
        return;
      }
      for (const request of Object.values(state.requests))
        if (
          !request.accepted &&
          !state.blocks?.[request.requestId]?.accepted &&
          !blockExecutions.has(request.requestId) &&
          !wholeExecutions.has(request.requestId)
        )
          releaseRequest(state, request);
    },
  );
}

export function sellerInvoiceRecovery(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
): Pick<SessionSeller, 'recoverBill'> {
  return {
    recoverBill: (requestId) =>
      exclusive(async () => {
        const state = context.store.read();
        const pending = state.requests[requestId];
        if (
          !pending?.bill ||
          pending.accepted ||
          state.blocks?.[requestId] ||
          state.state !== SESSION_STATES.OPEN ||
          context.options.now() >= state.terms.expiresAt
        )
          return undefined;
        return billFor(pending.bill);
      }),
  };
}
async function releaseUnbilledSeller(
  context: BatchSellerContext,
  requestId: string,
) {
  let released = false;
  await context.store.update((state) => {
    requireIdleWriter(state, requestId);
    const request = state.requests[requestId];
    const progress = state.blocks?.[requestId];
    if (
      !request ||
      request.accepted ||
      (request.bill && BigInt(request.bill.chargedAtomic) !== 0n) ||
      progress?.accepted ||
      progress?.pending
    )
      return;
    releaseRequest(state, request);
    released = true;
  });
  if (released) {
    context.blockExecutions.delete(requestId);
    context.wholeExecutions.delete(requestId);
  }
  return released;
}

async function releaseExecution(context: BatchSellerContext, id: string) {
  if (!context.blockExecutions.delete(id)) return;
  const state = context.store.read();
  const row = state.blocks?.[id];
  if (
    state.maxInFlight &&
    row?.accepted &&
    !row.accepted.terminal &&
    !row.pending
  )
    await stopAtPrefix(context.store, row.accepted);
}

export function prefixPort(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
): Pick<
  SessionBlockSeller,
  'blockWindow' | 'stopAtPrefix' | 'releaseUnbilled' | 'releaseBlocks'
> {
  const { store, options } = context;
  return {
    releaseBlocks: (requestId) =>
      exclusive(
        () => releaseExecution(context, requestId),
        (context.blockExecutions.has(requestId) ||
          store.releasedBlock(requestId)) && { release: requestId },
      ),
    releaseUnbilled: (requestId) =>
      exclusive(
        () => releaseUnbilledSeller(context, requestId),
        context.blockExecutions.has(requestId) && { release: requestId },
      ),
    ...(store.read().maxInFlight && {
      blockWindow: options.maxInFlight,
      stopAtPrefix: (prefix) =>
        exclusive(async () => {
          await stopAtPrefix(store, prefix);
          context.blockExecutions.delete(prefix.bill.requestId);
        }, store.prefixRelease(prefix)),
    }),
  };
}
