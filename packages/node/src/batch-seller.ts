// Seller host for one explicitly provisioned buyer/session; authenticated Iroh never supplies chain truth.
import { completeInferenceTelemetry } from '@gyblos/inference/observation';
import {
  BATCH_METHODS,
  BatchChannelError,
  batchError,
  batchFail,
  batchSessionRequest,
  matchBatchTerms,
  verifyBatchQuote,
  type BatchChannelRequest,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  type BatchStreamTextEvent,
} from '@gyblos/protocol/batch-stream';
import {
  FREE_EXECUTION_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { wireExecutionResult } from '@gyblos/protocol/execution-wire';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  type SessionBlockAck,
} from '@gyblos/protocol/session-blocks';
import type { RouteProbe } from '@gyblos/transport-iroh';
import type {
  BatchBlockExchange,
  BatchChannelService,
} from '@gyblos/transport-iroh/batch-server';

import { isBlockSeller } from './batch-block-ports';
import { createSellerBlockPlan } from './batch-block-seller';
import { batchLiveOffer, generateBatch } from './batch-generation';
import { publishSessionReceipt, sessionReceiptPayment } from './batch-receipts';
import { SELLER_UNBILLED_RELEASE_FAILED } from './constants';
import { sellerExecutionTelemetry } from './free-telemetry';
import type { PaidSellerReceiptOptions } from './receipt-seller';
import { requireBlocksForLongRequest } from './seller-long-requests';
import type { LiveSellerOffer } from './seller-offer-set';

export interface SellerBatchSessionOptions {
  receipts?: (index: number) => PaidSellerReceiptOptions;
  blockTargetTokens?: number;
  telemetry?: import('./seller-sessions').SellerSessionOptions['telemetry'];
  session: SessionSeller;
  terms: Readonly<PaymentSessionTerms>;
  offers: () => readonly LiveSellerOffer[];
  now: () => number;
}
function batchObserver(
  request: BatchExecutionRequest,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  transport: ExecutionTransport,
) {
  try {
    return sellerExecutionTelemetry(
      request,
      {
        telemetry: options.telemetry
          ? {
              ...options.telemetry,
              engineKind: options.telemetry.engineKind(live.index),
            }
          : undefined,
        nodeId: options.terms.sellerNodeId,
        meter: live.meter,
      },
      Boolean(transport.onDelta || transport.blocks),
      transport.route,
    );
  } catch {
    /* Optional metadata cannot block generation. */
  }
}
// What the transport hands one execution: streaming, block exchange and its connection's path.
interface ExecutionTransport {
  onFragment?: () => Promise<void>;
  onDelta?: (text: string, event: BatchStreamTextEvent) => Promise<void>;
  blocks?: BatchBlockExchange;
  route?: RouteProbe;
}
async function releaseFailed(
  session: SessionSeller,
  requestId: string | undefined,
  signal: AbortSignal,
  error: unknown,
) {
  if (
    requestId &&
    !signal.aborted &&
    batchError(error).code === PAID_EXECUTION_CODES.ENGINE
  )
    await session.releaseUnbilled?.(requestId).catch(() => {
      if (error && typeof error === 'object' && Object.isExtensible(error))
        Object.defineProperty(error, SELLER_UNBILLED_RELEASE_FAILED, {
          value: true,
        });
    });
}
function refuseReasoning(
  event: BatchStreamTextEvent,
  plan: unknown,
  quote: SignedOfferV2,
) {
  if (event !== BATCH_STREAM.events.REASONING) return;
  if (quote.offer.reasoning === REASONING_LEVELS.OFF)
    return batchFail(PAID_EXECUTION_CODES.ENGINE);
  if (plan) return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
}
async function executeObserved(
  request: BatchExecutionRequest,
  peer: string,
  signal: AbortSignal,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  transport: ExecutionTransport,
) {
  const { onDelta, blocks } = transport;
  const receivedAt = options.now();
  const started = performance.now();
  let first: number | null = null;
  const base = options.session.snapshot().cumulativeAtomic;
  const observer = batchObserver(request, options, live, transport);
  let plan: Awaited<ReturnType<typeof createSellerBlockPlan>> | undefined;
  let requestId: string | undefined;
  try {
    plan = blocks
      ? await createSellerBlockPlan(
          request,
          options,
          live,
          peer,
          signal,
          blocks,
        )
      : undefined;
    const pending = plan?.pending ?? (await batchSessionRequest(request));
    requestId = pending.requestId;
    const result = await generateBatch(
      request,
      pending,
      plan?.session ?? options.session,
      peer,
      live,
      options.now,
      signal,
      plan || onDelta
        ? async (text, check, event) => {
            if (text) first ??= Math.floor(performance.now() - started);
            refuseReasoning(event, plan, request.quote);
            if (plan) await plan.delta(text, check);
            else await onDelta?.(text, event);
            if (text && !signal.aborted) observer?.firstToken();
          }
        : undefined,
      (duration) => observer?.generated(duration),
      transport.onFragment,
    );
    const wire = { ...result, value: wireExecutionResult(result.value) };
    const completed = plan ? await plan.complete(wire.value) : wire;
    // Every paid session request is attested, with or without blocks: the bill is the same signed
    // recount either way, and its digest is the one both halves of the receipt bind.
    if (options.receipts) {
      try {
        publishSessionReceipt(
          options.receipts(live.index),
          request,
          pending.requestDigest,
          result.value,
          sessionReceiptPayment(request, options.terms, base, completed.bill),
          receivedAt,
          first,
          Math.floor(performance.now() - started),
        );
      } catch {
        /* Optional attestations never change the signed approval or repeat generation. */
      }
    }
    completeInferenceTelemetry(observer, request.input, result.value);
    return completed;
  } catch (error) {
    observer?.failed(
      signal.aborted
        ? FREE_EXECUTION_CODES.CANCELLED
        : FREE_EXECUTION_CODES.ENGINE,
    );
    await releaseFailed(options.session, requestId, signal, error);
    throw error;
  } finally {
    await plan?.release();
  }
}
async function executeHeld(
  request: BatchExecutionRequest,
  peer: string,
  signal: AbortSignal,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  transport: ExecutionTransport,
) {
  const hold = live.reserve();
  if (!hold) return batchFail(SESSION_CODES.REQUEST_DECLINED);
  const { engine, readiness } = hold;
  const held = { ...live, engine, readiness };
  try {
    return await executeObserved(
      request,
      peer,
      signal,
      options,
      held,
      transport,
    );
  } finally {
    hold.release();
  }
}
async function exchange(
  request: BatchChannelRequest,
  peer: string,
  signal: AbortSignal,
  options: SellerBatchSessionOptions,
  onDelta?: (text: string, event: BatchStreamTextEvent) => Promise<void>,
  blocks?: BatchBlockExchange,
  blockMode?: boolean,
  route?: RouteProbe,
  onFragment?: () => Promise<void>,
) {
  signal.throwIfAborted();
  const session = options.session;
  if (
    request.method === BATCH_METHODS.PREPARE ||
    request.method === BATCH_METHODS.OPEN ||
    request.method === BATCH_METHODS.EXECUTE
  ) {
    const quote = request.params.quote;
    if ('terms' in request.params && request.params.terms)
      matchBatchTerms(request.params.terms, options.terms);
    const offer = await verifyBatchQuote(
      quote,
      options.terms,
      peer,
      options.now(),
    );
    signal.throwIfAborted();
    if (request.method === BATCH_METHODS.PREPARE) {
      try {
        const checkedAt = options.now();
        validateOfferV2Time(offer, checkedAt);
        if (checkedAt >= options.terms.expiresAt)
          return batchFail(SESSION_CODES.LIMIT);
      } catch (error) {
        throw batchError(error);
      }
    }
    const live = batchLiveOffer(
      offer,
      options.offers(),
      options.now(),
      request.method === BATCH_METHODS.EXECUTE
        ? SESSION_CODES.REQUEST_DECLINED
        : PAID_EXECUTION_CODES.BUSY,
    );
    if (
      (blockMode || blocks) &&
      (!live.meter.stablePrefix || !isBlockSeller(session))
    )
      return batchFail(SESSION_CODES.UNAVAILABLE);
    requireBlocksForLongRequest(request, live, Boolean(blockMode || blocks));
    if (request.method === BATCH_METHODS.PREPARE)
      return { terms: structuredClone(options.terms) };
    if (request.method === BATCH_METHODS.OPEN)
      return { snapshot: await session.open(request.params.payload) };
    if (request.params.channelId !== session.snapshot().channelId)
      return batchFail(SESSION_CODES.BINDING);
    return executeHeld(request.params, peer, signal, options, live, {
      onDelta,
      blocks,
      route,
      onFragment,
    });
  }
  const channel =
    request.method === BATCH_METHODS.APPROVE
      ? request.params.voucher.channelId
      : request.params.channelId;
  if (channel !== session.snapshot().channelId)
    return batchFail(SESSION_CODES.BINDING);
  if (request.method === BATCH_METHODS.APPROVE) {
    await session.accept(request.params.bill, request.params.voucher, peer);
    return { snapshot: session.snapshot() };
  }
  if (request.method === BATCH_METHODS.CLOSE)
    return { settlement: await session.close() };
  return { snapshot: session.snapshot() };
}
export function createSellerBatchSession(
  input: SellerBatchSessionOptions,
): BatchChannelService {
  const options = {
    ...input,
    terms: matchBatchTerms(input.terms, input.terms),
  };
  let active = false;
  const run = async <T>(
    peer: string,
    signal: AbortSignal,
    operation: () => Promise<T>,
  ) => {
    if (peer !== options.terms.buyerNodeId)
      throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
    signal.throwIfAborted();
    if (active) return batchFail(SESSION_CODES.BUSY);
    active = true;
    try {
      return await operation();
    } finally {
      active = false;
    }
  };
  return {
    exchange: (
      request,
      peer,
      signal,
      onDelta,
      blocks,
      blockMode,
      route,
      onFragment,
    ) =>
      run(peer, signal, () =>
        exchange(
          request,
          peer,
          signal,
          options,
          onDelta,
          blocks,
          blockMode,
          route,
          onFragment,
        ),
      ),
    resumeBlock: (approval, peer, signal) =>
      run(peer, signal, async (): Promise<SessionBlockAck> => {
        const session = options.session;
        if (!isBlockSeller(session))
          return batchFail(SESSION_CODES.UNAVAILABLE);
        const intent = await session.resumeBlock(approval, peer);
        signal.throwIfAborted();
        return {
          version: approval.version,
          kind: SESSION_BLOCK_KINDS.ACK,
          channelId: approval.channelId,
          requestId: approval.requestId,
          requestDigest: approval.requestDigest,
          index: approval.index,
          blockDigest: intent.digest,
          cumulativeAtomic: intent.bill.cumulativeAtomic,
        };
      }),
  };
}
