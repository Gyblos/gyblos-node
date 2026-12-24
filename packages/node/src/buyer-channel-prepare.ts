// Authenticates a new channel's terms before the buyer commits a journal slot or deposit.
import { randomBytes } from 'node:crypto';

import type { PriceGuardResult } from '@gyblos/core/price-guard';
import type { recountSessionInput } from '@gyblos/core/session-input';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchError,
  batchFail,
  matchBatchTerms,
  requiresAgentLimits,
  verifyBatchQuote,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import { inferenceAllowsToolCalls } from '@gyblos/protocol/inference';
import { usesCertifiedOutputPrefixes } from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PAYMENT_SESSION,
  PaymentSessionError,
  SESSION_CODES,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  createBatchChannelClient,
  type BatchDestination,
} from '@gyblos/transport-iroh/batch-client';

import type { BuyerBatchContext } from './batch-buyer-types';
import {
  UnopenedQuoteError,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
import {
  connectionLost,
  remoteBusy,
  sellerUnreached,
  UnsentSellerBusyError,
} from './buyer-paid-error';
import type { BuyerSessionOptions } from './buyer-session';

export interface ModelMeters {
  meter?: ChatTokenizer;
  meterFor?(modelId: string): ChatTokenizer;
}

export function meterForModel(options: ModelMeters, modelId: string) {
  const meter = options.meterFor?.(modelId) ?? options.meter;
  if (!meter) throw new Error('No tokenizer meter for the quote model.');
  return meter;
}

const declaredMeter = () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
const DECLARED_CHAT_METER: ChatTokenizer = {
  input: declaredMeter,
  chat: declaredMeter,
  output: declaredMeter,
  count: declaredMeter,
};

export function meterForQuote(options: ModelMeters, quote: SignedOfferV2) {
  return quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED
    ? DECLARED_CHAT_METER
    : meterForModel(options, quote.offer.selection.modelId);
}

export function quoteUsesWholeResponse(
  options: ModelMeters,
  quote: SignedOfferV2,
) {
  if (quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED) return true;
  const meter = meterForQuote(options, quote);
  return typeof meter.stablePrefix !== 'function';
}

export class RefusedChannelPreparation extends BatchChannelError {}
export function verifyOpeningQuote<Remote extends BatchDestination>(
  options: BuyerSessionOptions<Remote>,
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
) {
  return verifyBatchQuote(
    quote,
    terms,
    options.endpoint.id().toString(),
    options.now(),
  );
}
function requiresCertifiedPrefixes(quote: SignedOfferV2) {
  return (
    quote.offer.meteringMode === CONTROL_METERING_MODES.RECOUNTED &&
    usesCertifiedOutputPrefixes(quote.offer.selection.modelId)
  );
}

export function routedBuyerContext<Remote extends BatchDestination>(
  channel: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  input: ReturnType<typeof recountSessionInput>['input'],
  meter: ChatTokenizer,
) {
  const callable = inferenceAllowsToolCalls(input);
  const certified = typeof meter.stablePrefix === 'function';
  if (requiresCertifiedPrefixes(quote) && channel.blockMode && !certified)
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  const whole =
    callable ||
    quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED ||
    !certified;
  const context = whole ? channel.wholeResponse() : channel;
  const { terms, blockMode } = context;
  if (blockMode && typeof meter.stablePrefix !== 'function')
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  if (
    quote.offer.meteringMode !== CONTROL_METERING_MODES.DECLARED &&
    requiresAgentLimits(input) &&
    !blockMode &&
    !callable &&
    typeof meter.stablePrefix === 'function'
  )
    throw new UnsentLongRequestError(
      terms.sellerNodeId,
      new BatchChannelError(PAID_EXECUTION_CODES.UNSUPPORTED),
    );
  return context;
}
export class UnsentSellerChoiceError extends PaymentSessionError {
  constructor(
    code: PaymentSessionError['code'],
    readonly nodeId?: string,
    readonly priceChange?: PriceGuardResult,
  ) {
    super(code);
  }
}

export class UnsentChannelRequestError extends Error {
  readonly code: BatchChannelError['code'];
  constructor(
    readonly nodeId: string,
    cause: unknown,
  ) {
    super('Channel request was not sent', { cause });
    const own =
      cause instanceof PaymentSessionError ||
      (cause instanceof BatchChannelError &&
        (!cause.remote || remoteBusy(cause)));
    this.code = own ? cause.code : SESSION_CODES.UNAVAILABLE;
  }
}

export class UnsentLongRequestError extends UnsentChannelRequestError {
  constructor(nodeId: string, cause: unknown) {
    super(nodeId, cause);
    this.name = 'UnsentLongRequestError';
  }
}

export class UnsentPausedSellerError extends UnsentLongRequestError {
  constructor(nodeId: string, cause: unknown) {
    super(nodeId, cause);
    this.name = 'UnsentPausedSellerError';
  }
}

function refusedLongRequest(
  nodeId: string,
  error: unknown,
  signal: AbortSignal,
) {
  if (signal.aborted) return error;
  if (remoteBusy(error)) return new UnsentSellerBusyError(nodeId, true);
  if (batchError(error).code === PAID_EXECUTION_CODES.EXPIRED)
    return new UnopenedQuoteError(nodeId);
  return new UnsentLongRequestError(nodeId, error);
}

export function rejectRefusedQuestion(
  nodeId: string,
  error: unknown,
  signal: AbortSignal,
  extended: boolean,
) {
  rejectUnreached(nodeId, error);
  if (
    error instanceof BatchClientError &&
    error.remote &&
    error.code === PAID_EXECUTION_CODES.BUDGET_EXHAUSTED
  )
    throw new UnsentPausedSellerError(nodeId, error);
  if (extended) throw refusedLongRequest(nodeId, error, signal);
}

export function rejectUnfinishedClose(
  nodeId: string,
  cause: unknown,
  signal: AbortSignal,
  switching: boolean,
): never {
  if (
    signal.aborted ||
    remoteBusy(cause) ||
    !(cause instanceof BatchChannelError)
  )
    throw cause;
  if (!switching) rejectUnreached(nodeId, cause);
  const failure =
    !cause.remote && cause.code === PAID_EXECUTION_CODES.TIMEOUT
      ? cause
      : new PaymentSessionError(SESSION_CODES.UNAVAILABLE, { cause });
  throw switching ? failure : new UnsentChannelRequestError(nodeId, failure);
}

async function withChannelAuthorization<T>(
  authorize: BuyerSessionOptions<BatchDestination>['authorizeRequest'],
  quote: SignedOfferV2,
  signal: AbortSignal,
  start: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (authorize) {
    const release = await authorize(quote, signal);
    if (signal.aborted) {
      await release?.().catch(() => undefined);
      signal.throwIfAborted();
    }
  }
  return start();
}

export type StartChannelWork = <T>(work: () => Promise<T>) => Promise<T>;

export function channelTurnAuthority(
  authorize: BuyerSessionOptions<BatchDestination>['authorizeRequest'],
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  let started = false;
  let pending: Promise<void> | undefined;
  const start: StartChannelWork = (work) => {
    signal.throwIfAborted();
    if (started || !authorize) return work();
    let finishWrite!: () => void;
    pending = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    return withChannelAuthorization(authorize, quote, signal, () => {
      started = true;
      finishWrite();
      return work();
    }).finally(finishWrite);
  };
  return { start, settled: () => pending };
}

export async function verifyUnsentPoolQuote(
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
  peer: string,
  now: number,
) {
  try {
    return await verifyBatchQuote(quote, terms, peer, now);
  } catch (error) {
    if (!(error instanceof BatchChannelError) || error.remote) throw error;
    if (error.code === SESSION_CODES.LIMIT)
      throw new UnsentChannelLimitError(quote.offer.nodeId);
    if (error.code === PAID_EXECUTION_CODES.EXPIRED)
      throw new UnopenedQuoteError(quote.offer.nodeId);
    throw error;
  }
}

export class UnsentChannelPeerError extends BatchChannelError {
  constructor(readonly nodeId: string) {
    super(PAID_EXECUTION_CODES.PEER);
  }
}
export function rejectUnreached(nodeId: string, error: unknown) {
  if (sellerUnreached(error))
    throw new UnsentSellerBusyError(nodeId, true, true);
}
const SAID_UNSENT = [
  UnsentChannelLimitError,
  UnsentChannelPeerError,
  UnsentOpeningError,
  UnsentSellerChoiceError,
  UnsentSessionPreflightError,
];
const timedOut = (cause: unknown) =>
  cause instanceof DOMException && cause.name === 'TimeoutError';
export function unsentQuestion(
  nodeId: string,
  error: unknown,
  signal: AbortSignal,
) {
  const failed =
    error instanceof PaymentSessionError || error instanceof BatchChannelError;
  if (
    SAID_UNSENT.some((kind) => error instanceof kind) ||
    !(failed || timedOut(error))
  )
    return error;
  const late = timedOut(error) || timedOut(signal.reason);
  return new UnsentChannelRequestError(
    nodeId,
    late ? new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT) : error,
  );
}
export type PreparedChannel = Awaited<ReturnType<typeof prepareNewChannel>>;
export async function prepareNewChannel<Remote extends BatchDestination>(
  options: Pick<
    BuyerSessionOptions<Remote>,
    | 'endpoint'
    | 'destination'
    | 'transport'
    | 'meter'
    | 'meterFor'
    | 'now'
    | 'openingSupportsBlocks'
  >,
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
  extended = false,
) {
  const meter = meterForQuote(options, quote);
  const blocks =
    options.openingSupportsBlocks === true &&
    typeof meter.stablePrefix === 'function' &&
    quote.offer.meteringMode !== CONTROL_METERING_MODES.DECLARED;
  const client = createBatchChannelClient(
    options.endpoint,
    options.destination(terms),
    terms.sellerNodeId,
    { ...options.transport, now: options.now, blocks },
  );
  try {
    const reply = await client.exchange(
      {
        version: BATCH_CHANNEL.version,
        method: BATCH_METHODS.PREPARE,
        requestId: randomBytes(PAYMENT_SESSION.requestIdBytes).toString('hex'),
        params: { quote, terms, ...(extended && { agentLimits: true }) },
      },
      signal,
    );
    if (!reply.result || !('terms' in reply.result))
      return batchFail(SESSION_CODES.BINDING);
    matchBatchTerms(reply.result.terms, terms);
    const signature = quote.signature;
    const binding = canonicalJson(terms);
    let used = false;
    return {
      consume(
        current: SignedOfferV2,
        proposed: PaymentSessionTerms,
        blockMode: boolean,
        needsExtended: boolean,
      ) {
        if (
          used ||
          (needsExtended && !extended) ||
          current.signature !== signature ||
          canonicalJson(proposed) !== binding ||
          blockMode !== blocks
        )
          return false;
        used = true;
        return true;
      },
    };
  } catch (error) {
    if (error instanceof BatchClientError) {
      if (error.code === PAID_EXECUTION_CODES.PEER)
        throw new UnsentChannelPeerError(terms.sellerNodeId);
      if (error.code === PAID_EXECUTION_CODES.EXPIRED)
        throw new UnopenedQuoteError(terms.sellerNodeId);
      const unreached = connectionLost(error) && !signal.aborted;
      if (remoteBusy(error) || unreached)
        throw new UnsentSellerBusyError(terms.sellerNodeId, true, unreached);
    }
    rejectRefusedQuestion(terms.sellerNodeId, error, signal, extended);
    throw error;
  } finally {
    await client.close();
    await client.settled();
  }
}

export async function prepareOpening<Remote extends BatchDestination>(
  options: Parameters<typeof prepareNewChannel<Remote>>[0] & {
    preparation?: PreparedChannel;
  },
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
  extended: boolean,
  start: StartChannelWork,
) {
  if (extended || options.openingSupportsBlocks !== undefined)
    return start(() =>
      prepareNewChannel(options, quote, terms, signal, extended),
    );
  return options.preparation;
}
