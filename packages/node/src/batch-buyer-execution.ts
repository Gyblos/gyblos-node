// Preflight and verified-use approval for one chosen seller; no selection, UI, retries or chain construction.
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { recountSessionInput } from '@gyblos/core/session-input';
import { verifyInferenceUsage } from '@gyblos/inference/conversation';
import {
  BATCH_METHODS,
  BatchChannelError,
  batchError,
  batchExecutionDigest,
  batchFail,
  batchSessionRequest,
  buildBatchExecutionRequest,
  matchBatchTerms,
  requiresAgentLimits,
  verifyBatchQuote,
  type BatchChannelResult,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type {
  FreeExecutionBuildInput,
  FreeExecutionResult,
} from '@gyblos/protocol/free-execution';
import { inferenceAllowsToolCalls } from '@gyblos/protocol/inference';
import {
  parseOfferSignatureV2,
  parseOfferV2,
  validateOfferV2Time,
} from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type SessionBill,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';
import { sessionBlockRequestDigest as blockDigest } from '@gyblos/protocol/session-blocks';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { runBuyerBlocks } from './batch-block-buyer';
import { isBlockBuyer } from './batch-block-ports';
import { executeOpenedBatchBuyer } from './batch-buyer-opened';
import { stoppableContext } from './batch-buyer-stop';
import type { BuyerBatchContext, OpeningProgress } from './batch-buyer-types';
import {
  publishBuyerSessionReceipt,
  sessionReceiptPayment,
} from './batch-receipts';
import {
  RefusedChannelPreparation,
  refusedLongRequest,
  remotePreparationBusy,
  UnsentChannelRequestError,
  UnsentLongRequestError,
} from './buyer-channel-prepare';
import { verifyDecline } from './buyer-declined-request';
import {
  ExpiredFundedQuoteError,
  recoverBuyerOpening,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
import { BUYER_OVERBILLED_DIAGNOSTICS } from './constants';
import {
  declaredCharge,
  declaredInflated,
  verifyDeclaredUsage,
} from './declared-usage';
import { bounded } from './operation';
import { firstByteAt, markRequestLastByte, timedOpen } from './request-timing';

export function batchBuyerSnapshot(
  result: BatchChannelResult,
  channelId: string,
) {
  if (!('snapshot' in result) || result.snapshot.channelId !== channelId)
    return batchFail(SESSION_CODES.BINDING);
  return result.snapshot;
}
function reportOverbilled<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
) {
  const { component, operation, phase, code, level, outcome } =
    BUYER_OVERBILLED_DIAGNOSTICS;
  createDiagnostics({
    component,
    operation,
    phases: [phase],
    codes: [code],
    sink: context.options.diagnostics,
  })
    .start()
    .report({ phase, code, level, outcome });
  try {
    context.options.onOverbilled?.(context.terms.sellerNodeId);
  } catch {
    return;
  }
}
function verifiedCharge<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  result: FreeExecutionResult,
) {
  let usage;
  try {
    usage =
      quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED
        ? verifyDeclaredUsage(input, result)
        : verifyInferenceUsage(input, result, context.options.meter);
  } catch {
    return batchFail(SESSION_CODES.UNVERIFIED);
  }
  const { inputTokens, outputTokens } = usage;
  const declared = quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED;
  if (declared && declaredInflated(usage, result)) reportOverbilled(context);
  if (outputTokens && declared) return declaredCharge(usage, quote.offer);
  return outputTokens
    ? String(
        chargeV2(
          { input: inputTokens, output: outputTokens },
          quote.offer.prices,
        ),
      )
    : '0';
}
export async function openBuyerChannel<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: Pick<
    import('@gyblos/protocol/batch-channel').BatchExecutionRequest,
    'quote' | 'channelId'
  >,
  signal: AbortSignal,
  payload: string,
) {
  const snapshot = batchBuyerSnapshot(
    await context.rpc(
      BATCH_METHODS.OPEN,
      { payload, quote: request.quote, terms: context.terms },
      signal,
    ),
    request.channelId,
  );
  if (snapshot.expiresAt !== context.terms.expiresAt)
    return batchFail(SESSION_CODES.BINDING);
  return snapshot;
}
export function verifyOpeningTime(
  quote: SignedOfferV2,
  expiresAt: number,
  now: number,
) {
  validateOfferV2Time(quote.offer, now);
  if (now >= expiresAt) return batchFail(SESSION_CODES.LIMIT);
}
export function openSessionBuyer(
  buyer: SessionBuyer,
  blocks: boolean,
  check: () => void,
) {
  if (blocks && isBlockBuyer(buyer)) return buyer.open(check, true);
  return buyer.open(check);
}
export async function verifyPreparation<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  extended: boolean,
  terms = context.terms,
) {
  const { rpc, options } = context;
  try {
    const prepared = await rpc(
      BATCH_METHODS.PREPARE,
      { quote, terms, ...(extended && { agentLimits: true }) },
      signal,
    );
    if (!('terms' in prepared)) return batchFail(SESSION_CODES.BINDING);
    matchBatchTerms(prepared.terms, terms);
  } catch (error) {
    if (extended) throw refusedLongRequest(terms.sellerNodeId, error, signal);
    if (
      remotePreparationBusy(error) &&
      !options.buyer.snapshot().channelId &&
      !options.buyer.openingRecovery?.pending()
    )
      throw new RefusedChannelPreparation(error.code, true);
    throw error;
  }
}
export async function verifyBuyerQuote<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { options, terms } = context;
  signal.throwIfAborted();
  if (await bounded(options.unresolved(), signal))
    return batchFail(SESSION_CODES.UNVERIFIED);
  await bounded(options.verify(quote, signal), signal);
  await verifyBatchQuote(
    quote,
    terms,
    options.endpoint.id().toString(),
    options.now(),
  );
  verifyOpeningTime(quote, terms.expiresAt, options.now());
  signal.throwIfAborted();
}

function rejectExpiredUnsent(seller: string, error: unknown): never {
  const failure = batchError(error);
  if (failure.code === PAID_EXECUTION_CODES.EXPIRED)
    throw new UnsentChannelRequestError(seller, failure);
  throw error;
}

export function openingSink(
  sink: ((progress: OpeningProgress) => void) | undefined,
  requestId: string,
) {
  return (
    sink &&
    ((progress: Omit<OpeningProgress, 'requestId'>) =>
      sink({ ...progress, requestId }))
  );
}

function rejectExpiredFunded(error: unknown): never {
  const { code } = batchError(error);
  if (code === PAID_EXECUTION_CODES.EXPIRED)
    throw new ExpiredFundedQuoteError(code);
  if (code === SESSION_CODES.EXPIRED)
    throw new UnsentSessionPreflightError(code);
  throw error;
}

function routedBuyerContext<Remote extends BatchDestination>(
  channel: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  input: ReturnType<typeof recountSessionInput>['input'],
) {
  const callable = inferenceAllowsToolCalls(input);
  const whole =
    quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED || callable;
  const context = whole ? channel.wholeResponse() : channel;
  const { options, terms, blockMode } = context;
  if (blockMode && typeof options.meter.stablePrefix !== 'function')
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  if (
    quote.offer.meteringMode !== CONTROL_METERING_MODES.DECLARED &&
    requiresAgentLimits(input) &&
    !blockMode &&
    !callable &&
    typeof options.meter.stablePrefix === 'function'
  )
    throw new UnsentLongRequestError(
      terms.sellerNodeId,
      new BatchChannelError(PAID_EXECUTION_CODES.UNSUPPORTED),
    );
  return context;
}
export async function runBuyerBatch<Remote extends BatchDestination>(
  channel: BuyerBatchContext<Remote>,
  value: SignedOfferV2,
  data: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: (text: string) => Promise<void>,
) {
  const quote = {
    offer: parseOfferV2(value.offer),
    signature: parseOfferSignatureV2(value.signature),
  };
  const { input } = recountSessionInput(quote, data, channel.options.meter);
  const context = routedBuyerContext(channel, quote, input);
  const { options, terms, blockMode } = context;
  const verify = (current: AbortSignal) =>
    verifyBuyerQuote(context, quote, current);
  const unsent = rejectExpiredUnsent.bind(undefined, terms.sellerNodeId);
  await verify(signal).catch(unsent);
  const extended = requiresAgentLimits(input);
  if (!options.preparation?.consume(quote, terms, blockMode, extended))
    await verifyPreparation(context, quote, signal, extended);
  await verify(signal).catch(unsent);
  const release = options.unsentRelease?.(quote.offer.requestId);
  const { request, started } = await recoverBuyerOpening(
    options.buyer,
    async () => {
      signal.throwIfAborted();
      const payload = await openSessionBuyer(
        options.buyer,
        channel.blockMode,
        () => {
          signal.throwIfAborted();
          verifyOpeningTime(quote, terms.expiresAt, options.now());
        },
      );
      const channelId = options.buyer.snapshot().channelId;
      const prepared = buildBatchExecutionRequest(channelId, quote, input);
      const started = performance.now();
      await verify(signal);
      return async () => {
        await timedOpen(() =>
          openBuyerChannel(context, prepared, signal, payload),
        );
        return { request: prepared, started };
      };
    },
    verify,
    signal,
    options.financialPermission,
    openingSink(options.onOpeningProgress, quote.offer.requestId),
  ).catch(async (error: unknown) => {
    if (error instanceof UnsentOpeningError && error.canReleaseInference)
      await release?.().catch(() => undefined);
    throw error;
  });
  await verify(signal).catch(async (error: unknown) => {
    await release?.().catch(() => undefined);
    rejectExpiredFunded(error);
  });
  await options.beforeInference?.(
    request.requestId,
    {
      requestId: request.requestId,
      channelId: request.channelId,
      sellerNodeId: terms.sellerNodeId,
      baseAtomic: options.buyer.snapshot().cumulativeAtomic,
    },
    await (blockMode ? blockDigest : batchExecutionDigest)(request),
  );
  signal.throwIfAborted();
  const stoppable = stoppableContext(context, request);
  if (blockMode) return runBuyerBlocks(stoppable, request, signal, onDelta);
  return runBuyerSession(stoppable, request, {
    started,
    verifyUsage: async (result) =>
      verifiedCharge(context, quote, input, result),
    signal,
    onDelta,
  });
}

// One paid session request without blocks: execute, verify, approve, then attest it like a block
// request (same evidence, same digest as the seller's half).
async function runBuyerSession<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  request: import('@gyblos/protocol/batch-channel').BatchExecutionRequest,
  steps: {
    started: number;
    verifyUsage: (result: FreeExecutionResult) => Promise<string>;
    signal: AbortSignal;
    onDelta?: (text: string) => Promise<void>;
  },
) {
  const { options, terms, rpc, approve } = context;
  const { signal, onDelta, started } = steps;
  const pending = await batchSessionRequest(request);
  let first: number | null = null;
  let billed: SessionBill | undefined;
  const baseAtomic = options.buyer.snapshot().cumulativeAtomic;
  const generated = await executeOpenedBatchBuyer(
    {
      buyer: options.buyer,
      execute: async () => {
        const result = await rpc(
          BATCH_METHODS.EXECUTE,
          request,
          signal,
          async (text) => {
            if (text) first ??= firstByteAt(started);
            await onDelta?.(text);
          },
        ).catch((error: unknown) =>
          verifyDecline(context, pending, request.channelId, signal, error),
        );
        if (!('bill' in result)) return batchFail();
        billed = result.bill;
        return result;
      },
      verifyUsage: steps.verifyUsage,
      accept: approve,
    },
    pending,
    signal,
  );
  markRequestLastByte(first !== null);
  const bill = billed;
  if (bill)
    publishBuyerSessionReceipt(
      options.receipt,
      request,
      pending.requestDigest,
      generated,
      () => sessionReceiptPayment(request, terms, baseAtomic, bill),
      first,
      Math.floor(performance.now() - started),
    );
  return generated;
}
