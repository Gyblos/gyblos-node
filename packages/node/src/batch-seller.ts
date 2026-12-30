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
import type { ExecutionResult } from '@gyblos/protocol/free-execution';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
  type SessionBill,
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

import { isBlockSeller, sellerBlockProfile } from './batch-block-ports';
import {
  createSellerBlockPlan,
  releaseFailed,
  sellerSnapshot,
} from './batch-block-seller';
import { batchLiveOffer, generateBatch } from './batch-generation';
import type { ReceiptIntervals } from './batch-receipt-intervals';
import { publishSessionReceipt, sessionReceiptPayment } from './batch-receipts';
import { sellerExecutionTelemetry } from './free-telemetry';
import { paidEnding } from './paid-answer-time';
import type { PaidSellerReceiptOptions } from './receipt-seller';
import { requireBlocksForLongRequest } from './seller-long-requests';
import type { LiveSellerOffer } from './seller-offer-set';
import { withChannelEarnings } from './upstream-run';

export interface SellerBatchSessionOptions {
  receipts?: (index: number) => PaidSellerReceiptOptions;
  blockTargetTokens?: number;
  telemetry?: import('./seller-sessions').SellerSessionOptions['telemetry'];
  session: SessionSeller;
  terms: Readonly<PaymentSessionTerms>;
  offers: () => readonly LiveSellerOffer[];
  onUndeliveredUnbilled?: () => void;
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
  halt?: AbortSignal;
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
function publishExecution(
  request: BatchExecutionRequest,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  done: {
    requestDigest: string;
    value: ExecutionResult;
    bill: SessionBill;
    base: string | ReceiptIntervals | undefined;
    receivedAt: number;
    first: number | null;
    started: number;
  },
) {
  // Every paid session request is attested, with or without blocks: the bill is the same signed
  // recount either way, and its digest is the one both halves of the receipt bind.
  if (!options.receipts) return;
  try {
    publishSessionReceipt(
      options.receipts(live.index),
      request,
      done.requestDigest,
      done.value,
      sessionReceiptPayment(request, options.terms, done.base, done.bill),
      done.receivedAt,
      done.first,
      Math.floor(performance.now() - done.started),
    );
  } catch {
    /* Optional attestations never change the signed approval or repeat generation. */
  }
}
async function executeObserved(
  request: BatchExecutionRequest,
  peer: string,
  signal: AbortSignal,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  transport: ExecutionTransport,
  accepted?: (bill: SessionBill) => void,
) {
  const receivedAt = options.now();
  const started = performance.now();
  let first: number | null = null;
  const base = options.session.snapshot().cumulativeAtomic;
  const observer = batchObserver(request, options, live, transport);
  const sessionMs = options.session.snapshot().expiresAt - receivedAt;
  const { halt, close } = paidEnding(transport.halt, request.input, sessionMs);
  let plan: Awaited<ReturnType<typeof createSellerBlockPlan>> | undefined;
  let requestId: string | undefined;
  try {
    if (transport.blocks)
      plan = await createSellerBlockPlan(
        request,
        options,
        live,
        peer,
        signal,
        transport.blocks,
        halt,
        accepted,
      );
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
      plan || transport.onDelta
        ? async (text, check, event) => {
            if (text) first ??= Math.floor(performance.now() - started);
            refuseReasoning(event, plan, request.quote);
            if (plan) await plan.delta(text, check);
            else await transport.onDelta?.(text, event);
            if (text && !signal.aborted) observer?.firstToken();
          }
        : undefined,
      (duration) => observer?.generated(duration),
      transport.onFragment,
      { halt, delivered: plan?.delivered },
      plan?.recounted,
    );
    const wire = { ...result, value: wireExecutionResult(result.value) };
    const completed = plan ? await plan.complete(wire.value) : wire;
    publishExecution(request, options, live, {
      requestDigest: pending.requestDigest,
      value: result.value,
      bill: completed.bill,
      base: plan ? plan.receipt : base,
      receivedAt,
      first,
      started,
    });
    completeInferenceTelemetry(observer, request.input, result.value);
    return completed;
  } catch (error) {
    observer?.failed(
      signal.aborted || transport.halt?.aborted
        ? FREE_EXECUTION_CODES.CANCELLED
        : FREE_EXECUTION_CODES.ENGINE,
    );
    await releaseFailed(options.session, requestId, signal, error, plan);
    throw error;
  } finally {
    close();
    await plan?.release();
  }
}
async function executeHeld(
  request: BatchExecutionRequest,
  peer: string,
  signal: AbortSignal,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  wire: ExecutionTransport,
) {
  const hold = live.reserve();
  if (!hold) return batchFail(PAID_EXECUTION_CODES.BUSY);
  const { engine, readiness } = hold;
  const { onUndeliveredUnbilled } = options;
  const held = { ...live, engine, readiness, onUndeliveredUnbilled };
  try {
    return await withChannelEarnings(
      held,
      peer,
      options.terms.protocolFeeBps,
      Boolean(wire.blocks && request.quote.offer.blockWindow),
      (offer, onBill) =>
        executeObserved(request, peer, signal, options, offer, wire, onBill),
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
  halt?: AbortSignal,
) {
  signal.throwIfAborted();
  const session = options.session;
  if (
    request.method === BATCH_METHODS.PREPARE ||
    request.method === BATCH_METHODS.OPEN ||
    request.method === BATCH_METHODS.EXECUTE
  ) {
    if ('terms' in request.params && request.params.terms)
      matchBatchTerms(request.params.terms, options.terms);
    const offer = await verifyBatchQuote(
      request.params.quote,
      options.terms,
      peer,
      options.now(),
      session.depositAtomic?.(),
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
    const width = isBlockSeller(session) ? session.blockWindow : undefined;
    if (offer.blockWindow !== width) return batchFail(SESSION_CODES.BINDING);
    const live = batchLiveOffer(offer, options.offers(), options.now());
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
      halt,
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
  if (request.method === BATCH_METHODS.CLOSE) {
    const { refundedAtomic, transaction, ...settled } = await session.close();
    if (refundedAtomic === null || transaction === null)
      return batchFail(SESSION_CODES.UNVERIFIED);
    return { settlement: { ...settled, refundedAtomic, transaction } };
  }
  return sellerSnapshot(session, request.params.absentRequestId);
}
export function createSellerBatchSession(
  input: SellerBatchSessionOptions,
): BatchChannelService {
  const terms = matchBatchTerms(input.terms, input.terms);
  const options = { ...input, terms };
  const { session } = options;
  const profile = sellerBlockProfile(session, terms, options.now);
  const limit = profile.blockWindow ?? 1;
  let active = 0;
  let managing = false;
  const run = async <T>(
    peer: string,
    signal: AbortSignal,
    operation: () => Promise<T>,
    shared = false,
  ) => {
    if (peer !== options.terms.buyerNodeId)
      throw new BatchChannelError(PAID_EXECUTION_CODES.PEER);
    signal.throwIfAborted();
    if (managing || active >= (shared ? limit : 1))
      return batchFail(SESSION_CODES.BUSY);
    managing = !shared;
    active++;
    try {
      return await operation();
    } finally {
      active--;
      managing = false;
    }
  };
  return {
    ...profile,
    awaitsApproval: (approval, peer) =>
      isBlockSeller(session)
        ? session.awaitsApproval?.(approval, peer)
        : undefined,
    exchange: (request, peer, signal, ...tail) =>
      run(
        peer,
        signal,
        () => exchange(request, peer, signal, options, ...tail),
        request.method === BATCH_METHODS.SNAPSHOT ||
          (Boolean(tail[1] || tail[2]) &&
            (request.method === BATCH_METHODS.EXECUTE ||
              request.method === BATCH_METHODS.PREPARE ||
              request.method === BATCH_METHODS.OPEN)),
      ),
    resumeBlock: (approval, peer, signal) =>
      run(peer, signal, async (): Promise<SessionBlockAck> => {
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
