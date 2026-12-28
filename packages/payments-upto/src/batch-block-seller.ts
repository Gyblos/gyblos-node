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
} from '@gyblos/protocol/session-blocks';

import {
  acknowledgeBlock,
  intentFor,
  prepareBlock,
  progressFor,
  sameBlock,
} from './batch-block-operations';
import { billFor, voucherFor } from './batch-session-checks';
import { active, reserve } from './batch-session-common';
import { releaseRequest } from './batch-session-released-requests';
import type { serial } from './batch-session-store';
import type { BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';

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
  const state = store.read();
  active(state, options.now());
  const progress = progressFor(state, intent);
  const duplicate = sameBlock(progress.accepted, intent);
  if (!duplicate && !sameBlock(progress.pending?.intent ?? null, intent))
    return sessionFail(SESSION_CODES.BINDING);
  if (
    voucher.channelId !== state.channelId ||
    voucher.maxClaimableAmount !== intent.bill.cumulativeAtomic
  )
    return sessionFail(SESSION_CODES.BINDING);
  if (!state.opening) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const verdict = await waitBatch(
    context.facilitator.verify(
      {
        x402Version: 2,
        accepted: {
          ...context.requirements,
          amount: intent.bill.chargedAtomic,
        },
        payload: {
          type: 'voucher',
          channelConfig: state.opening.channelConfig,
          voucher,
        },
      },
      { ...context.requirements, amount: intent.bill.chargedAtomic },
    ),
    options.operationMs,
  );
  if (!verdict.isValid || verdict.payer !== options.terms.buyer)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (duplicate) return;
  await store.update((record) => {
    const current = progressFor(record, intent);
    if (!sameBlock(current.pending?.intent ?? null, intent))
      return sessionFail(SESSION_CODES.BINDING);
    record.voucher = voucher;
    record.cumulativeAtomic = intent.bill.cumulativeAtomic;
    acknowledgeBlock(record, intent, options.now());
  });
  if (intent.terminal) context.blockExecutions.delete(intent.bill.requestId);
}

export async function reserveSuperseding(
  { store, options, blockExecutions, wholeExecutions }: BatchSellerContext,
  next: SessionRequest,
  blocks: boolean,
) {
  await reserve(store, next, options.now(), blocks, undefined, (state) => {
    for (const request of Object.values(state.requests))
      if (
        !request.accepted &&
        !state.blocks?.[request.requestId]?.accepted &&
        !blockExecutions.has(request.requestId) &&
        !wholeExecutions.has(request.requestId)
      )
        releaseRequest(state, request);
  });
  (blocks ? blockExecutions : wholeExecutions).add(next.requestId);
}

export function sellerInvoiceRecovery(
  context: BatchSellerContext,
  exclusive: ReturnType<typeof serial>,
): Pick<SessionSeller, 'recoverBill' | 'releaseUnbilled'> {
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
    releaseUnbilled: (requestId) =>
      exclusive(() => releaseUnbilledSeller(context, requestId)),
  };
}
async function releaseUnbilledSeller(
  context: BatchSellerContext,
  requestId: string,
) {
  let released = false;
  await context.store.update((state) => {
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
  if (released) context.blockExecutions.delete(requestId);
  return released;
}
