// Shared buyer session facade: financial recovery never replays inference; remote settlement needs own proof.
import { randomBytes } from 'node:crypto';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchError,
  batchFail,
  matchBatchTerms,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import {
  createBatchChannelClient,
  windowEndpoint,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import {
  finishRecoveredWindow,
  sellerHoldsBlock,
  sendAnswerApproval,
  sendBlockApproval,
} from './batch-approval';
import { isBlockBuyer } from './batch-block-ports';
import { closeBatchChannel, closeOperations } from './batch-buyer-close';
import { batchBuyerSnapshot, verifyPreparation } from './batch-buyer-execution';
import {
  openBuyerBatch,
  resendBuyerOpening,
  type ResendSignals,
} from './batch-buyer-opening';
import type {
  BuyerBatchContext,
  BuyerBatchSessionOptions,
} from './batch-buyer-types';
import { executeQuestion } from './batch-buyer-window';
import { reconcileUnanswered } from './batch-seller-proof';
import {
  meterForModel,
  quoteUsesWholeResponse,
  UnsentChannelRequestError,
} from './buyer-channel-prepare';
import { UnsentSellerBusyError } from './buyer-paid-error';
import { BUYER_CHANNEL_DIAGNOSTICS } from './constants';
import { bounded } from './operation';

export {
  CutQuestionError,
  DeclinedChannelRequest,
  DeclinedEndedChannel,
  DeclinedEngineFailure,
  DeclinedExpiredQuote,
  UnchargedCutError,
} from './buyer-declined-request';
export {
  ClosedChannelQuoteError,
  ExpiredFundedQuoteError,
  UnopenedQuoteError,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
export { UnsentChannelPeerError } from './buyer-channel-prepare';
export type {
  BuyerBatchSessionOptions,
  BuyerStopping,
  OpeningProgress,
} from './batch-buyer-types';
type ChannelTransport<Remote extends BatchDestination> = Pick<
  BuyerBatchContext<Remote>,
  'client' | 'rpc' | 'approve'
>;
// One protocol's client for a channel; `releaseOther` frees the buyer's other idle connection first.
function channelTransport<Remote extends BatchDestination>(
  options: BuyerBatchContext<Remote>['options'],
  blockStreams: boolean,
  releaseOther: () => void,
): ChannelTransport<Remote> {
  const raw = createBatchChannelClient(
    options.endpoint,
    options.destination,
    options.terms.sellerNodeId,
    { ...options.transport, now: options.now, blocks: blockStreams },
  );
  const client: typeof raw = {
    ...raw,
    exchange: (...args) => {
      releaseOther();
      return raw.exchange(...args);
    },
    resumeBlock: (...args) => {
      releaseOther();
      return raw.resumeBlock(...args);
    },
  };
  const rpc: BuyerBatchContext<Remote>['rpc'] = async (
    method,
    params,
    signal,
    onDelta,
    blocks,
    deadlineMs,
  ) => {
    const request = parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: randomBytes(PAYMENT_SESSION.requestIdBytes).toString('hex'),
      method,
      params,
    });
    const reply = await client.exchange(
      request,
      signal,
      onDelta,
      blocks,
      deadlineMs,
    );
    if (!reply.result) return batchFail();
    return reply.result;
  };
  const approve: BuyerBatchContext<Remote>['approve'] = async (
    bill,
    voucher,
    signal,
  ) => {
    const snapshot = batchBuyerSnapshot(
      await rpc(BATCH_METHODS.APPROVE, { bill, voucher }, signal),
      voucher.channelId,
    );
    if (
      snapshot.cumulativeAtomic !== voucher.maxClaimableAmount ||
      snapshot.reservedAtomic !== '0'
    )
      return batchFail(SESSION_CODES.BINDING);
  };
  return { client, rpc, approve };
}
function createContext<Remote extends BatchDestination>(
  input: BuyerBatchSessionOptions<Remote>,
): BuyerBatchContext<Remote> {
  const options = {
    ...input,
    terms: matchBatchTerms(input.terms, input.terms),
  };
  const terms = options.terms;
  if (options.endpoint.id().toString() !== terms.buyerNodeId)
    return batchFail(PAID_EXECUTION_CODES.PEER);
  const openingMeter = options.openingQuote
    ? meterForModel(options, options.openingQuote.offer)
    : options.meter;
  const openingWhole = options.openingQuote
    ? quoteUsesWholeResponse(options, options.openingQuote)
    : false;
  const blockMode =
    isBlockBuyer(options.buyer) &&
    (options.buyer.usesBlocks() ||
      (!openingWhole &&
        !options.buyer.snapshot().channelId &&
        typeof openingMeter?.stablePrefix === 'function'));
  // One client per protocol. A channel that checkpoints keeps a second, whole-response client for the
  // requests that cannot (a declared offer has no tokenizer to certify prefixes). The seller admits one
  // data connection per buyer, so each client releases the other's idle connection before it is used.
  // As between PREPARE and OPEN, a close the seller has not seen yet can refuse the next connection.
  let whole: ChannelTransport<Remote> | undefined;
  const primary = channelTransport(options, blockMode, () =>
    whole?.client.release(),
  );
  const context: BuyerBatchContext<Remote> = {
    blockMode,
    options,
    terms,
    ...primary,
    active: false,
    async closeInterrupted() {
      const signal = AbortSignal.any([
        context.lifetime.signal,
        AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
      ]);
      const { component, operation, phase, code } = BUYER_CHANNEL_DIAGNOSTICS;
      const diagnostic = createDiagnostics({
        component,
        operation,
        phases: [phase],
        codes: [code],
        sink: options.diagnostics,
      }).start();
      await closeBatchChannel(context, signal).catch(() =>
        diagnostic.report({ phase, code }),
      );
    },
    lifetime: new AbortController(),
    clients: () => [primary.client, ...(whole ? [whole.client] : [])],
    // A view for one request's transport: exclusive() keeps `active` on the channel itself, never here.
    wholeResponse: () => {
      if (!blockMode) return context;
      whole ??= channelTransport(options, false, () =>
        primary.client.release(),
      );
      return { ...context, ...whole, blockMode: false };
    },
  };
  return context;
}
async function exclusive<T, Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  operation: (signal: AbortSignal) => Promise<T>,
  external?: AbortSignal,
  network = true,
  timeoutMs: number = TRANSPORT_TIMEOUTS.requestMs,
) {
  if (context.active || context.lanes?.size)
    return batchFail(SESSION_CODES.BUSY);
  context.active = true;
  const signal = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(network ? [context.lifetime.signal] : []),
    ...(external ? [external] : []),
  ]);
  const running = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return operation(signal);
  });
  function finished() {
    context.active = false;
  }
  context.completion = running.then(finished, finished);
  try {
    return await bounded(running, signal);
  } catch (error) {
    if (signal.aborted)
      throw new BatchChannelError(PAID_EXECUTION_CODES.CANCELLED);
    if (
      error instanceof UnsentChannelRequestError ||
      error instanceof UnsentSellerBusyError
    )
      throw error;
    throw batchError(error);
  }
}
async function recover<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  const buyer = context.options.buyer;
  if (context.blockMode && isBlockBuyer(buyer)) {
    const pending = buyer.pendingBlockRequest();
    if (pending) {
      const settled = await bounded(
        buyer.reconcile((id) => bounded(context.options.observe(id), signal)),
        signal,
      );
      signal.throwIfAborted();
      if (settled) return true;
      if (context.options.now() >= context.terms.expiresAt) {
        await closeBatchChannel(context, signal);
        return true;
      }
      const recovered = await bounded(buyer.recoverBlockApproval(), signal);
      signal.throwIfAborted();
      const hidden = recovered?.intent.terminal;
      if (hidden) context.options.onUndelivered?.(context.terms.sellerNodeId);
      const held =
        hidden && (await sellerHoldsBlock(context, recovered, signal));
      if (recovered && (held || !hidden)) {
        try {
          await sendBlockApproval(context, buyer, recovered, signal);
          if (await finishRecoveredWindow(buyer, recovered)) return true;
        } catch (error) {
          if (batchError(error).code !== SESSION_CODES.CLOSED) throw error;
          await closeBatchChannel(context, signal);
          return true;
        }
      }
      // Interrupted generation cannot resume safely. Close this exact channel, never the prompt.
      if (!held) await closeBatchChannel(context, signal);
      return true;
    }
  }
  const approval = await bounded(
    context.options.buyer.recoverApproval(),
    signal,
  );
  signal.throwIfAborted();
  if (!approval) return false;
  await sendAnswerApproval(context, approval, signal);
  return true;
}
export function createBuyerBatchSession<Remote extends BatchDestination>(
  options: BuyerBatchSessionOptions<Remote>,
) {
  const window =
    isBlockBuyer(options.buyer) && options.buyer.blockWindow
      ? windowEndpoint(options.endpoint, options.destination)
      : undefined;
  const context = createContext(
    window ? { ...options, endpoint: window.endpoint } : options,
  );
  return {
    execute: (
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal?: AbortSignal,
      onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
    ) =>
      executeQuestion(
        createContext,
        exclusive,
        context,
        quote,
        input,
        signal,
        onDelta,
      ),
    open: (quote: SignedOfferV2, signal?: AbortSignal) =>
      openBuyerBatch(context, quote, signal, exclusive),
    resendOpening: (quote: SignedOfferV2, ...signals: ResendSignals) =>
      resendBuyerOpening(context, quote, signals, exclusive),
    checkAgentLimits: (
      quote: SignedOfferV2,
      signal: AbortSignal,
      terms = context.terms,
    ) =>
      exclusive(
        context,
        (current) =>
          verifyPreparation(
            quoteUsesWholeResponse(context.options, quote)
              ? context.wholeResponse()
              : context,
            quote,
            current,
            true,
            terms,
          ),
        signal,
      ),
    recoverApproval: (signal?: AbortSignal) =>
      exclusive(context, (current) => recover(context, current), signal),
    status: (signal?: AbortSignal) =>
      exclusive(
        context,
        async (current) =>
          batchBuyerSnapshot(
            await context.rpc(
              BATCH_METHODS.SNAPSHOT,
              { channelId: options.buyer.snapshot().channelId },
              current,
            ),
            options.buyer.snapshot().channelId,
          ),
        signal,
      ),
    ...closeOperations(context, exclusive),
    reconcile: (signal?: AbortSignal) =>
      exclusive(
        context,
        (current) => reconcileUnanswered(context, options, current),
        signal,
        false,
      ),
    ...clientLifecycle(context, window),
  };
}

function clientLifecycle<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  window: ReturnType<typeof windowEndpoint<Remote>> | undefined,
) {
  const clients = () => [
    ...context.clients(),
    ...Array.from(context.lanes ?? []).flatMap((lane) => lane.clients()),
  ];
  return {
    releaseConnection() {
      if (context.active || context.lanes?.size) return;
      window?.release();
      for (const client of context.clients()) client.release(true);
    },
    disconnect: async () => {
      context.lifetime.abort();
      window?.close();
      await Promise.all(clients().map((client) => client.close()));
    },
    settled: async () => {
      await Promise.all(clients().map((client) => client.settled()));
    },
  };
}
