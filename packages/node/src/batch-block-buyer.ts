// Incremental verification uses the shared inference pipeline; approval is durable before transport sends it.
import { createHash } from 'node:crypto';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { chargeV2 } from '@gyblos/core/pricing-v2';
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
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  SESSION_CODES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import {
  sessionBlockRequestDigest,
  type SessionBlockBuyer,
} from '@gyblos/protocol/session-blocks';
import type {
  BatchBlockClient,
  BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import { stoppableContext } from './batch-buyer-stop';
import type { BuyerBatchContext } from './batch-buyer-types';
import {
  publishBuyerSessionReceipt,
  sessionReceiptPayment,
} from './batch-receipts';
import { verifyDecline } from './buyer-declined-request';
import { PaidUndeliveredError } from './buyer-paid-error';
import { bounded } from './operation';
import { firstByteAt, markRequestLastByte } from './request-timing';
import { channelDeposit, sessionApproval } from './session-accounting';

function priced(
  request: BatchExecutionRequest,
  usage: { inputTokens: number; outputTokens: number },
) {
  if (
    usage.inputTokens + usage.outputTokens >
    request.quote.offer.model.contextTokens
  )
    return batchFail(SESSION_CODES.LIMIT);
  return {
    ...usage,
    chargedAtomic: usage.outputTokens
      ? String(
          chargeV2(
            { input: usage.inputTokens, output: usage.outputTokens },
            request.quote.offer.prices,
          ),
        )
      : '0',
  };
}
function openChannel<Remote extends BatchDestination>(
  { options, terms }: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  const check = () => {
    signal.throwIfAborted();
    if (options.now() >= terms.expiresAt)
      return batchFail(SESSION_CODES.CLOSED);
  };
  check();
  return check;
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
      const { cumulativeAtomic } = buyer.snapshot();
      const revealed = callbacks.revealedFinal();
      if (!revealed) options.onUndelivered?.(terms.sellerNodeId);
      throw new PaidUndeliveredError(
        error,
        terms.sellerNodeId,
        sessionApproval({
          approvedAtomic: String(BigInt(cumulativeAtomic) - BigInt(baseAtomic)),
          cumulativeAtomic,
          depositAtomic: channelDeposit(terms, buyer),
        }),
        revealed,
      );
    }
    if (options.settleInterrupted && callbacks.hasAcknowledgedPrefix()) {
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

function blockCallbacks<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: BatchExecutionRequest,
  pending: SessionRequest,
  buyer: SessionBlockBuyer,
  baseAtomic: string,
  check: () => void,
  recounted: RecountedInput,
): BatchBlockClient & {
  hasAcknowledgedPrefix(): boolean;
  paidFinal(): boolean;
  revealedFinal(): boolean;
} {
  const { options } = context;
  const { input, inputTokens } = recounted;
  const meter = verificationMeter(input, inputTokens, recounted.meter);
  let partial = false;
  let paid = false;
  let revealed = false;
  return {
    hasAcknowledgedPrefix: () => partial,
    paidFinal: () => paid,
    revealedFinal: () => revealed,
    verification: {
      binding: {
        channelId: request.channelId,
        requestId: pending.requestId,
        requestDigest: pending.requestDigest,
      },
      request: pending,
      baseAtomic,
      depositAtomic: channelDeposit(options.terms, buyer),
      maxTokens: request.input.maxTokens,
      blockTargetTokens: BATCH_SESSION_DEFAULTS.blockTargetTokens,
      async verify(text, terminal) {
        if (!terminal) check();
        let usage;
        try {
          usage = terminal
            ? verifyInferenceUsage(input, terminal, meter)
            : verifyInferencePrefix(input, text, meter);
        } catch {
          return batchFail(SESSION_CODES.UNVERIFIED);
        }
        return priced(request, usage);
      },
      async claim(claimed) {
        check();
        let usage;
        try {
          usage = verifyInferenceClaim(input, claimed, meter);
        } catch {
          return batchFail(SESSION_CODES.UNVERIFIED);
        }
        return priced(request, usage);
      },
    },
    approve: async (intent, transportCheck) => {
      partial = false;
      revealed = false;
      const voucher = await buyer.approveBlock(
        intent,
        intent.bill.chargedAtomic,
        () => {
          check();
          transportCheck();
        },
      );
      paid = intent.terminal;
      return voucher;
    },
    acknowledge: async (intent) => {
      await buyer.acknowledgeBlock(intent);
      partial = !intent.terminal;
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
async function beginBuyerBlocks(
  buyer: SessionBlockBuyer,
  pending: SessionRequest,
  messages: FreeExecutionBuildInput['messages'],
  keyId: string | undefined,
  signal: AbortSignal,
) {
  await bounded(
    buyer.beginBlocks(pending, buyerQuestionDigest(messages, keyId)),
    signal,
  );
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
  const pending = {
    requestId: request.requestId,
    requestDigest: await sessionBlockRequestDigest(request),
    maxAtomic: request.quote.offer.maxAtomic,
  };
  const baseAtomic = buyer.snapshot().cumulativeAtomic;
  const check = openChannel(context, signal);
  await beginBuyerBlocks(
    buyer,
    pending,
    request.input.messages,
    options.credentialId?.(request.requestId),
    signal,
  );
  check();
  const callbacks = blockCallbacks(
    context,
    request,
    pending,
    buyer,
    baseAtomic,
    check,
    recounted,
  );
  const result = await stoppableContext(context, request)
    .rpc(
      BATCH_METHODS.EXECUTE,
      request,
      signal,
      async (text) => {
        if (text) first ??= firstByteAt(started);
        await onDelta?.(text);
      },
      callbacks,
    )
    .catch(
      failedBlocks(
        context,
        callbacks,
        buyer,
        baseAtomic,
        pending,
        signal,
        () => first !== null,
      ),
    );
  markRequestLastByte(first !== null);
  signal.throwIfAborted();
  if (
    !('bill' in result) ||
    buyer.snapshot().reservedAtomic !== '0' ||
    buyer.snapshot().cumulativeAtomic !== result.bill.cumulativeAtomic
  )
    return batchFail(SESSION_CODES.BINDING);
  publishBuyerSessionReceipt(
    options.receipt,
    request,
    pending.requestDigest,
    result.value,
    () => sessionReceiptPayment(request, terms, baseAtomic, result.bill),
    first,
    Math.floor(performance.now() - started),
  );
  return result.value;
}
