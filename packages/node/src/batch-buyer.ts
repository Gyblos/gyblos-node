// Shared buyer session facade: financial recovery never replays inference; remote settlement needs own proof.
import { randomBytes } from 'node:crypto';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  AGENT_REQUEST_LIMITS,
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchError,
  batchExecutionInput,
  batchFail,
  batchRequestMs,
  matchBatchTerms,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
} from '@gyblos/protocol/session-blocks';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import {
  createBatchChannelClient,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import {
  batchBuyerSnapshot,
  runBuyerBatch,
  verifyPreparation,
} from './batch-buyer-execution';
import type {
  BuyerBatchContext,
  BuyerBatchSessionOptions,
} from './batch-buyer-types';
import { UnsentChannelRequestError } from './buyer-channel-prepare';
import { bounded } from './buyer-operation';
import { UnsentSellerBusyError } from './buyer-paid-error';
import { BUYER_CHANNEL_DIAGNOSTICS } from './constants';

export { DeclinedChannelRequest } from './buyer-declined-request';
export {
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
export { UnsentChannelPeerError } from './buyer-channel-prepare';
export type { BuyerBatchSessionOptions } from './batch-buyer-types';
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
  ) => {
    const request = parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: randomBytes(PAYMENT_SESSION.requestIdBytes).toString('hex'),
      method,
      params,
    });
    const reply = await client.exchange(request, signal, onDelta, blocks);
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
  // A channel that already checkpoints keeps doing so whatever the first new quote is (a declared one
  // runs whole-response per request); `declared` only picks the mode of a channel not opened yet.
  const blockMode =
    isBlockBuyer(options.buyer) &&
    (options.buyer.usesBlocks() ||
      (!options.declared &&
        !options.buyer.snapshot().channelId &&
        typeof options.meter.stablePrefix === 'function'));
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
      await close(context, signal).catch(() =>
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
  if (context.active) return batchFail(SESSION_CODES.BUSY);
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
  void running.then(
    () => {
      context.active = false;
    },
    () => {
      context.active = false;
    },
  );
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
        await close(context, signal);
        return true;
      }
      const recovered = await bounded(buyer.recoverBlockApproval(), signal);
      signal.throwIfAborted();
      if (recovered) {
        const { intent, voucher } = recovered;
        if (intent.terminal)
          context.options.onUndelivered?.(context.terms.sellerNodeId);
        try {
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
        } catch (error) {
          if (batchError(error).code !== SESSION_CODES.CLOSED) throw error;
          await close(context, signal);
          return true;
        }
        signal.throwIfAborted();
        await buyer.acknowledgeBlock(intent);
      }
      // Interrupted generation cannot resume safely. Close this exact channel, never the prompt.
      if (!recovered?.intent.terminal) await close(context, signal);
      return true;
    }
  }
  const approval = await bounded(
    context.options.buyer.recoverApproval(),
    signal,
  );
  signal.throwIfAborted();
  if (!approval) return false;
  await context.approve(approval.bill, approval.voucher, signal);
  signal.throwIfAborted();
  await context.options.buyer.acknowledge(approval.bill.requestId);
  return true;
}
async function close<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  signal: AbortSignal,
) {
  const result = await context.rpc(
    BATCH_METHODS.CLOSE,
    { channelId: context.options.buyer.snapshot().channelId },
    signal,
  );
  if (!('settlement' in result)) return batchFail();
  const observed = await context.options.buyer.reconcile((id) =>
    bounded(context.options.observe(id), signal),
  );
  if (!observed || canonicalJson(observed) !== canonicalJson(result.settlement))
    return batchFail(SESSION_CODES.UNVERIFIED);
  return observed;
}
function requestTimeout(
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  remaining: number,
) {
  let requestMs: number;
  try {
    requestMs =
      batchRequestMs(batchExecutionInput(quote, input)) +
      BATCH_SESSION_DEFAULTS.openMs +
      AGENT_REQUEST_LIMITS.buyerMarginMs;
  } catch {
    requestMs = TRANSPORT_TIMEOUTS.requestMs;
  }
  return Math.max(
    1,
    Math.min(remaining + BATCH_SESSION_DEFAULTS.operationMs, requestMs),
  );
}
export function createBuyerBatchSession<Remote extends BatchDestination>(
  options: BuyerBatchSessionOptions<Remote>,
) {
  const context = createContext(options);
  return {
    execute: (
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal?: AbortSignal,
      onDelta?: (text: string) => Promise<void>,
    ) =>
      exclusive(
        context,
        (current) => runBuyerBatch(context, quote, input, current, onDelta),
        signal,
        true,
        requestTimeout(quote, input, context.terms.expiresAt - options.now()),
      ),
    checkAgentLimits: (
      quote: SignedOfferV2,
      signal: AbortSignal,
      terms = context.terms,
    ) =>
      exclusive(
        context,
        (current) =>
          verifyPreparation(
            quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED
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
    close: (signal?: AbortSignal) =>
      exclusive(context, (current) => close(context, current), signal),
    reconcile: (signal?: AbortSignal) =>
      exclusive(
        context,
        async (current) => {
          await options.buyer.releaseAbandoned?.();
          return options.buyer.reconcile((id) =>
            bounded(options.observe(id), current),
          );
        },
        signal,
        false,
      ),
    disconnect: async () => {
      context.lifetime.abort();
      await Promise.all(context.clients().map((client) => client.close()));
    },
    settled: async () => {
      await Promise.all(context.clients().map((client) => client.settled()));
    },
  };
}
