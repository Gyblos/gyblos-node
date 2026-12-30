// Incremental verification uses the shared inference pipeline; approval is durable before transport sends it.
import { createHash } from 'node:crypto';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  verifyInferenceClaim,
  verifyInferencePrefix,
  verifyInferenceUsage,
} from '@gyblos/inference/conversation';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  batchFail,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type {
  ExecutionResult,
  FreeExecutionBuildInput,
} from '@gyblos/protocol/free-execution';
import {
  SESSION_CODES,
  type SessionBill,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import {
  sessionBlockRequestDigest,
  type SessionBlockBuyer,
  type SessionBlockIntent,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import type {
  BatchBlockClient,
  BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { blockCharge } from './batch-block-charge';
import { isBlockBuyer } from './batch-block-ports';
import { admitBuyerBlocks, stoppableContext } from './batch-buyer-stop';
import type { BuyerBatchContext } from './batch-buyer-types';
import {
  receiptIntervalsFor,
  type ReceiptIntervals,
} from './batch-receipt-intervals';
import {
  publishBuyerSessionReceipt,
  sessionReceiptPayment,
} from './batch-receipts';
import { verifyDecline } from './buyer-declined-request';
import { PaidUndeliveredError } from './buyer-paid-error';
import { trackDelivery } from './managed-delivery';
import { bounded } from './operation';
import { firstByteAt, markRequestLastByte } from './request-timing';
import { channelDeposit, sessionApproval } from './session-accounting';

function priced(
  request: BatchExecutionRequest,
  usage: SessionCheckpoint['usage'],
  terminal: boolean,
) {
  if (
    usage.inputTokens + usage.outputTokens >
    request.quote.offer.model.contextTokens
  )
    return batchFail(SESSION_CODES.LIMIT);
  return { ...usage, chargedAtomic: blockCharge(request, usage, terminal) };
}
function openChannel<Remote extends BatchDestination>(
  { options, terms }: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  return () => {
    signal.throwIfAborted();
    if (options.now() >= terms.expiresAt)
      return batchFail(SESSION_CODES.CLOSED);
  };
}
function failedBlocks<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  callbacks: ReturnType<typeof blockCallbacks>,
  buyer: SessionBlockBuyer,
  baseAtomic: string,
  pending: SessionRequest,
  signal: AbortSignal,
  shown: () => boolean,
) {
  const { options, terms } = context;
  return async (error: unknown): Promise<never> => {
    if (callbacks.paidFinal()) {
      const final = callbacks.paidFinal();
      if (!final) return batchFail(SESSION_CODES.BINDING);
      const { cumulativeAtomic, chargedAtomic } = final.bill;
      const revealed = callbacks.revealedFinal();
      if (!revealed) options.onUndelivered?.(terms.sellerNodeId);
      const failure = new PaidUndeliveredError(
        error,
        terms.sellerNodeId,
        sessionApproval({
          approvedAtomic: chargedAtomic,
          cumulativeAtomic,
          depositAtomic: channelDeposit(terms, buyer),
        }),
        revealed,
      );
      callbacks.delivery.failed(failure, final.bill);
      throw failure;
    }
    const prefix = callbacks.prefix();
    if (prefix && buyer.stopAtPrefix) {
      await buyer.stopAtPrefix(prefix);
      throw error;
    }
    if (options.settleInterrupted && prefix) {
      await context.closeInterrupted();
      throw error;
    }
    return verifyDecline(context, pending, signal, error, shown(), baseAtomic);
  };
}
interface RecountedInput {
  input: BatchExecutionRequest['input'];
  inputTokens: number;
  meter: ChatTokenizer;
}
function verificationMeter(
  input: BatchExecutionRequest['input'],
  inputTokens: number,
  source: ChatTokenizer,
): ChatTokenizer {
  const tracker =
    typeof source.stablePrefix === 'function'
      ? source.stablePrefixTracker?.()
      : undefined;
  return {
    ...source,
    chat: (messages, tools, choice) =>
      messages === input.messages &&
      tools === input.tools &&
      choice === input.toolChoice
        ? inputTokens
        : source.chat(messages, tools, choice),
    ...(tracker
      ? {
          stablePrefix: (text: string, targetTokens?: number) =>
            tracker.stablePrefix(text, targetTokens),
        }
      : {}),
  };
}

const acknowledgements = new WeakMap<SessionBlockBuyer, Promise<void>>();
function awaitingAck(buyer: SessionBlockBuyer) {
  let finish!: () => void;
  const turn = new Promise<void>((resolve) => {
    finish = resolve;
  });
  acknowledgements.set(buyer, turn);
  return () => {
    finish();
    if (acknowledgements.get(buyer) === turn) acknowledgements.delete(buyer);
  };
}
const finalBills = new WeakMap<ExecutionResult, SessionBill>();

function withFinalBill(value: ExecutionResult, bill: SessionBill | undefined) {
  if (bill) finalBills.set(value, bill);
  return value;
}

export function takeFinalBill(value: ExecutionResult, requestId: string) {
  const bill = finalBills.get(value);
  finalBills.delete(value);
  return bill?.requestId === requestId ? bill : undefined;
}

interface AcceptedBills {
  receipt?: ReceiptIntervals;
  final?: SessionBill;
}

function collectBills(pending: SessionRequest, track: boolean): AcceptedBills {
  return track ? { receipt: receiptIntervalsFor(pending) } : {};
}

function recordBill(
  bills: AcceptedBills,
  buyer: SessionBlockBuyer,
  intent: SessionBlockIntent,
) {
  bills.receipt?.accept(intent);
  if (intent.terminal && buyer.blockWindow)
    bills.final = buyer.acceptedBill?.(intent.bill.requestId);
}

interface BlockCallbacks extends BatchBlockClient {
  readonly bills: AcceptedBills;
  readonly delivery: ReturnType<typeof trackDelivery>;
  release(): void;
  prefix(): SessionBlockIntent | undefined;
  paidFinal(): SessionBlockIntent | undefined;
  revealedFinal(): boolean;
}
function blockBinding(request: BatchExecutionRequest, pending: SessionRequest) {
  return {
    channelId: request.channelId,
    requestId: pending.requestId,
    requestDigest: pending.requestDigest,
  };
}
function blockCallbacks<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: BatchExecutionRequest,
  pending: SessionRequest,
  buyer: SessionBlockBuyer,
  baseAtomic: string,
  check: () => void,
  { input, inputTokens, meter: source }: RecountedInput,
  delivery: BlockCallbacks['delivery'],
): BlockCallbacks {
  const meter = verificationMeter(input, inputTokens, source);
  let partial: SessionBlockIntent | undefined;
  let paid: SessionBlockIntent | undefined;
  const bills = collectBills(pending, !!context.options.receipt);
  let revealed = false;
  let release: (() => void) | undefined;
  return {
    release: () => release?.(),
    prefix: () => partial,
    paidFinal: () => paid,
    bills,
    delivery,
    revealedFinal: () => revealed,
    verification: {
      binding: blockBinding(request, pending),
      request: pending,
      baseAtomic,
      ...(buyer.blockWindow && {
        channelTotal: () => buyer.snapshot().cumulativeAtomic,
      }),
      depositAtomic: channelDeposit(context.options.terms, buyer),
      maxTokens: request.input.maxTokens,
      blockTargetTokens: BATCH_SESSION_DEFAULTS.blockTargetTokens,
      async verify(text, terminal) {
        if (!terminal) check();
        let usage;
        try {
          usage = terminal
            ? verifyInferenceUsage(input, terminal, meter)
            : verifyInferencePrefix(input, text, meter);
          if (terminal) delivery.verified(terminal.finishReason, usage);
        } catch {
          return batchFail(SESSION_CODES.UNVERIFIED);
        }
        return priced(request, usage, terminal !== null);
      },
      async claim(claimed) {
        check();
        let usage;
        try {
          usage = verifyInferenceClaim(input, claimed, meter);
        } catch {
          return batchFail(SESSION_CODES.UNVERIFIED);
        }
        return priced(request, usage, true);
      },
    },
    approve: async (intent, transportCheck) => {
      partial = undefined;
      revealed = false;
      if (buyer.blockWindow) release = awaitingAck(buyer);
      const { chargedAtomic } = intent.bill;
      const voucher = await buyer.approveBlock(intent, chargedAtomic, () => {
        check();
        transportCheck();
      });
      paid = intent.terminal ? intent : undefined;
      return voucher;
    },
    acknowledge: async (intent) => {
      await buyer.acknowledgeBlock(intent);
      recordBill(bills, buyer, intent);
      release?.();
      partial = intent.terminal ? undefined : intent;
    },
    revealed: () => {
      revealed = true;
    },
  };
}
export function buyerQuestionDigest(
  messages: FreeExecutionBuildInput['messages'],
  keyId: string | undefined,
) {
  return createHash('sha256')
    .update(
      canonicalJson([
        keyId ?? null,
        messages
          .filter((message) => message.role === FREE_CHAT_ROLES.USER)
          .map((message) => message.content),
      ]),
    )
    .digest('hex');
}

async function pendingRequest(
  request: BatchExecutionRequest,
): Promise<SessionRequest> {
  return {
    requestId: request.requestId,
    requestDigest: await sessionBlockRequestDigest(request),
    maxAtomic: request.quote.offer.maxAtomic,
  };
}

export async function runBuyerBlocks<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: BatchExecutionRequest,
  signal: AbortSignal,
  recounted: RecountedInput,
  onDelta?: (text: string) => Promise<void>,
) {
  const { options, terms } = context;
  const started = performance.now();
  let first: number | null = null;
  const buyer = options.buyer;
  if (!isBlockBuyer(buyer)) return batchFail(SESSION_CODES.UNAVAILABLE);
  const pending = await pendingRequest(request);
  const baseAtomic = buyer.snapshot().cumulativeAtomic;
  const check = openChannel(context, signal);
  const keyId = options.credentialId?.(request.requestId);
  const digest = buyerQuestionDigest(request.input.messages, keyId);
  await admitBuyerBlocks(
    context,
    buyer,
    request.channelId,
    pending,
    digest,
    signal,
    check,
    acknowledgements.get(buyer),
  );
  const block = blockCallbacks(
    context,
    request,
    pending,
    buyer,
    baseAtomic,
    check,
    recounted,
    trackDelivery(keyId, request.quote.offer.requestDigest, pending),
  );
  const failed = failedBlocks(
    context,
    block,
    buyer,
    baseAtomic,
    pending,
    signal,
    () => first !== null,
  );
  const emit = async (text: string) => {
    if (block.revealedFinal()) block.delivery.start();
    if (text) first ??= firstByteAt(started);
    await onDelta?.(text);
  };
  const result = await stoppableContext(context, request)
    .rpc(BATCH_METHODS.EXECUTE, request, signal, emit, block)
    .finally(block.release)
    .catch(failed);
  markRequestLastByte(first !== null);
  signal.throwIfAborted();
  if (
    !('bill' in result) ||
    (buyer.blockWindow
      ? !block.paidFinal() || !block.revealedFinal()
      : buyer.snapshot().reservedAtomic !== '0' ||
        buyer.snapshot().cumulativeAtomic !== result.bill.cumulativeAtomic)
  )
    return batchFail(SESSION_CODES.BINDING);
  publishBuyerSessionReceipt(
    options.receipt,
    request,
    pending.requestDigest,
    result.value,
    () =>
      sessionReceiptPayment(request, terms, block.bills.receipt, result.bill),
    first,
    Math.floor(performance.now() - started),
  );
  return withFinalBill(result.value, block.bills.final);
}
