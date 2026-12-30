import { createHash } from 'node:crypto';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  AGENT_REQUEST_LIMITS,
  BatchChannelError,
  batchExecutionInput,
  batchRequestMs,
} from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type {
  ExecutionResult,
  FreeExecutionBuildInput,
} from '@gyblos/protocol/free-execution';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import { runBuyerBatch } from './batch-buyer-execution';
import type {
  BuyerBatchContext,
  BuyerBatchSessionOptions,
} from './batch-buyer-types';
import { quoteUsesWholeResponse } from './buyer-channel-prepare';
import { bounded } from './operation';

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
interface LiveStart {
  digest: string;
  result: Promise<ExecutionResult>;
  observers: number;
  stream?: (text: string, reasoning?: boolean) => Promise<void>;
}
const starts = new WeakMap<object, Map<string, LiveStart>>();

async function observeStart(
  active: LiveStart,
  digest: string,
  window: number,
  signal?: AbortSignal,
) {
  if (active.digest !== digest)
    throw new BatchChannelError(SESSION_CODES.BINDING);
  if (active.observers >= window)
    throw new BatchChannelError(SESSION_CODES.BUSY);
  active.observers++;
  try {
    return structuredClone(
      await (signal ? bounded(active.result, signal) : active.result),
    );
  } finally {
    active.observers--;
  }
}

export async function executeQuestion<Remote extends BatchDestination>(
  createContext: (
    options: BuyerBatchSessionOptions<Remote>,
  ) => BuyerBatchContext<Remote>,
  exclusive: <T>(
    context: BuyerBatchContext<Remote>,
    operation: (signal: AbortSignal) => Promise<T>,
    external?: AbortSignal,
    network?: boolean,
    timeoutMs?: number,
  ) => Promise<T>,
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal?: AbortSignal,
  onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  const { options } = context;
  const { buyer } = options;
  const run = (lane: BuyerBatchContext<Remote>) =>
    exclusive(
      lane,
      (current) => runBuyerBatch(lane, quote, input, current, onDelta),
      signal,
      true,
      requestTimeout(quote, input, context.terms.expiresAt - options.now()),
    );
  if (
    !context.blockMode ||
    !isBlockBuyer(buyer) ||
    !buyer.blockWindow ||
    quoteUsesWholeResponse(options, quote)
  )
    return run(context);
  quote = structuredClone(quote);
  input = structuredClone(input);
  const id = quote.offer.requestId;
  const { credentialId } = options;
  const digest = createHash('sha256')
    .update(
      canonicalJson([
        quote,
        batchExecutionInput(quote, input),
        credentialId?.(id) ?? null,
      ]),
    )
    .digest('hex');
  const live = starts.get(context) ?? new Map<string, LiveStart>();
  const active = live.get(id);
  if (active) {
    if (onDelta && onDelta !== active.stream)
      throw new BatchChannelError(SESSION_CODES.BUSY);
    return observeStart(active, digest, buyer.blockWindow, signal);
  }
  const lanes = (context.lanes ??= new Set());
  if (
    context.active ||
    lanes.size >= buyer.blockWindow ||
    (lanes.size > 0 && !buyer.usesBlocks())
  )
    return Promise.reject(new BatchChannelError(SESSION_CODES.BUSY));
  const lane = createContext(options);
  lane.lifetime = context.lifetime;
  lanes.add(lane);
  const result = run(lane);
  starts.set(
    context,
    live.set(id, { digest, result, observers: 0, stream: onDelta }),
  );
  return result.finally(async () => {
    live.delete(id);
    try {
      await lane.completion;
      await Promise.all(lane.clients().map((client) => client.close()));
      await Promise.all(lane.clients().map((client) => client.settled()));
    } finally {
      lanes.delete(lane);
    }
  });
}
