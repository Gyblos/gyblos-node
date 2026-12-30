import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  type SessionBlockBuyer,
} from '@gyblos/protocol/session-blocks';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import type { BuyerBatchContext } from './batch-buyer-types';
import { BUYER_APPROVAL_DIAGNOSTICS } from './constants';
import { bounded } from './operation';

type SignedBlock = NonNullable<
  Awaited<ReturnType<SessionBlockBuyer['recoverBlockApproval']>>
>;
type SignedAnswer = NonNullable<
  Awaited<ReturnType<SessionBuyer['recoverApproval']>>
>;

export async function sellerHoldsBlock<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  { intent, voucher }: SignedBlock,
  signal: AbortSignal,
) {
  const reply = await context.rpc(
    BATCH_METHODS.SNAPSHOT,
    { channelId: voucher.channelId },
    signal,
  );
  return (
    'snapshot' in reply &&
    BigInt(reply.snapshot.cumulativeAtomic) >=
      BigInt(intent.bill.cumulativeAtomic)
  );
}

export async function finishRecoveredWindow(
  buyer: SessionBlockBuyer,
  { intent }: SignedBlock,
) {
  if (!buyer.blockWindow) return false;
  const id = intent.bill.requestId;
  if (!intent.terminal && !buyer.acceptedBill?.(id))
    await buyer.stopAtPrefix?.(intent);
  return !!buyer.acceptedBill?.(id);
}

export async function sendBlockApproval<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  buyer: SessionBlockBuyer,
  { intent, voucher }: SignedBlock,
  signal: AbortSignal,
) {
  await context.client.resumeBlock(
    {
      version: SESSION_BLOCKS.version,
      kind: SESSION_BLOCK_KINDS.APPROVAL,
      channelId: voucher.channelId,
      requestId: intent.bill.requestId,
      requestDigest: intent.bill.requestDigest,
      index: intent.index,
      blockDigest: intent.digest,
      voucher,
    },
    signal,
  );
  signal.throwIfAborted();
  await buyer.acknowledgeBlock(intent);
}

export async function sendAnswerApproval<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  { bill, voucher }: SignedAnswer,
  signal: AbortSignal,
) {
  await context.approve(bill, voucher, signal);
  signal.throwIfAborted();
  await context.options.buyer.acknowledge(bill.requestId);
}

export function reportPendingApproval<Remote extends BatchDestination>({
  options,
}: BuyerBatchContext<Remote>) {
  const { component, operation, phase, code } = BUYER_APPROVAL_DIAGNOSTICS;
  createDiagnostics({
    component,
    operation,
    phases: [phase],
    codes: [code],
    sink: options.diagnostics,
  })
    .start()
    .report({ phase, code });
}

async function pendingApproval<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  const { buyer } = context.options;
  if (context.blockMode && isBlockBuyer(buyer)) {
    const block = await bounded(buyer.recoverBlockApproval(), signal);
    if (block)
      return block.intent.terminal
        ? undefined
        : () => sendBlockApproval(context, buyer, block, signal);
  }
  const answer = await bounded(buyer.recoverApproval(), signal);
  return answer && (() => sendAnswerApproval(context, answer, signal));
}

export async function approveBeforeClose<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  if (context.options.now() >= context.terms.expiresAt) return;
  const send = await pendingApproval(context, signal).catch(() => undefined);
  signal.throwIfAborted();
  try {
    await send?.();
  } catch (error) {
    if (
      !(error instanceof BatchChannelError) ||
      !error.remote ||
      error.code === SESSION_CODES.BUSY
    )
      throw error;
  }
}
