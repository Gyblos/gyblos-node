// Composes free quote authentication, admission and one pinned-engine generation for one free offer, and
// prepares the seller's offer behind the free router on the seller's ledger. No payments, facilitator,
// No direct config/file/payment access; an injected publisher handles private receipt persistence.
import type { QuoteReadiness } from '@gyblos/core/control-quotes';
import {
  FreeExecutionAdmission,
  type FreeSellerLedger,
} from '@gyblos/core/free-admission';
import { generateInference } from '@gyblos/inference/conversation';
import { canonicalJson } from '@gyblos/protocol';
import {
  ENGINE_ERROR_CODES,
  ENGINE_ERROR_STOP_REASON,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
  OFFER_PRICING_KINDS,
  PUBLIC_RECORD_KINDS,
  type EngineKind,
  type FreeExecutionStopReason,
} from '@gyblos/protocol/constants';
import type {
  ModelSelection,
  SignedPublicV2,
} from '@gyblos/protocol/control-types';
import {
  EngineError,
  refusesOptions,
  type Engine,
  type EngineCapabilities,
  type EngineDescription,
} from '@gyblos/protocol/engine';
import { wireExecutionResult } from '@gyblos/protocol/execution-wire';
import {
  freeExecutionFail as fail,
  freeExecutionDigest,
  FreeExecutionError,
  parseFreeExecutionRequest,
  parseFreeExecutionResponse,
  verifyFreeExecutionRequest,
  type FreeExecutionRequest,
  type FreeExecutionResponse,
} from '@gyblos/protocol/free-execution';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import type { ToolChatMessage } from '@gyblos/protocol/tools';
import type { RouteProbe } from '@gyblos/transport-iroh';
import type { FreeExecutionService } from '@gyblos/transport-iroh/free-server';

import type { GenerationHold } from './control-readiness';
import type { DeclaredEstimate } from './declared-estimate';
import { runFreeAdmitted } from './free-admitted';
import { executionFailure } from './free-execution-failure';
import { freeInputTokens, supportedInput } from './free-execution-input';
import { createFreeStreamOutput } from './free-execution-stream';
import type { FreeMeter } from './free-meter';
import { createSellerFreeRouter } from './free-router';
import {
  finishSellerTelemetry,
  sellerExecutionTelemetry,
} from './free-telemetry';
import { createFreePolicy, type FreePolicy } from './policy-free';
import {
  sellerReceiptObservation,
  type SellerReceiptOptions,
} from './receipt-seller';
import type { FreeSellerOffer, SellerCatalogOffer } from './seller-offer';
import { uncountedFreeAnswer } from './stopped-generation';
import { upstreamRequest, type OfferUpstream } from './upstream-run';
import type { WelcomeOffer } from './welcome-promotion';
import {
  creditUsage,
  serveWelcome,
  welcomeAnswer,
  type WelcomeOutput,
} from './welcome-seller';

export interface SellerFreeExecutionOptions {
  upstream?: OfferUpstream;
  welcome?: WelcomeOffer;
  receipts?: SellerReceiptOptions;
  telemetry?: {
    sink: TelemetrySink;
    engineKind: EngineKind;
    now?: () => number;
  };
  owner: string;
  nodeId: string;
  offer: FreeSellerOffer;
  selection: ModelSelection;
  model: EngineDescription;
  capabilities: EngineCapabilities;
  engine: Engine;
  // Recounted with the model's tokenizer, or declared by the engine's provider.
  meter: FreeMeter;
  estimate?: DeclaredEstimate;
  readiness: () => QuoteReadiness;
  reserve?: () => GenerationHold | undefined;
  now: () => number;
  // The seller's one ledger (single use, concurrency, distinct buyers), shared by all its free offers.
  ledger: FreeSellerLedger;
}
function checkSignal(signal: AbortSignal) {
  if (signal.aborted) return fail(FREE_EXECUTION_CODES.CANCELLED);
}
function ready(options: SellerFreeExecutionOptions) {
  const state = options.readiness();
  const now = options.now();
  if (state.busy) return fail(FREE_EXECUTION_CODES.BUSY);
  if (state.observedAt > now || state.validUntil <= now)
    return fail(FREE_EXECUTION_CODES.ENGINE);
}
export function createSellerFreeExecution(
  options: SellerFreeExecutionOptions,
): Required<FreeExecutionService> {
  const policy = createFreePolicy(
    new FreeExecutionAdmission(options.offer.caps, options.ledger),
    options.meter,
  );
  return {
    respond: (value, peer, signal, ...rest) =>
      respond(value, peer, signal, options, policy, undefined, ...rest),
    stream: (value, peer, signal, ...rest) =>
      respond(value, peer, signal, options, policy, ...rest),
  };
}
function observedOutput(
  deliver: ((text: string) => Promise<void>) | undefined,
  receipt: ReturnType<typeof sellerReceiptObservation>,
  observer: ReturnType<typeof sellerExecutionTelemetry>,
  signal: AbortSignal,
) {
  return deliver
    ? async (text: string) => {
        await deliver(text);
        receipt?.text(text);
        if (!signal.aborted && text) observer?.firstToken();
      }
    : undefined;
}
function observeReceipt(
  options: SellerFreeExecutionOptions,
  request: FreeExecutionRequest,
  header: ResponseHeader,
  streaming: boolean,
  verifiedAt: number,
) {
  return request.credit
    ? undefined
    : sellerReceiptObservation(
        request,
        header.requestDigest,
        options.meter,
        options.receipts,
        streaming,
        verifiedAt,
      );
}
async function verifyRequest(
  request: FreeExecutionRequest,
  options: SellerFreeExecutionOptions,
  peer: string,
  signal: AbortSignal,
  verifiedAt: number,
) {
  await verifyFreeExecutionRequest(request, {
    owner: options.owner,
    nodeId: options.nodeId,
    remoteNodeId: peer,
    now: verifiedAt,
  });
  checkSignal(signal);
  if (Boolean(request.credit) !== Boolean(options.welcome))
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
}
function checkWelcomeStart(
  options: SellerFreeExecutionOptions,
  request: FreeExecutionRequest,
  confirm: () => void,
) {
  if (!request.credit) return;
  if (options.now() >= request.quote.offer.expiresAt)
    return fail(FREE_EXECUTION_CODES.EXPIRED);
  ready(options);
  confirm();
}
async function respond(
  value: unknown,
  peer: string,
  signal: AbortSignal,
  options: SellerFreeExecutionOptions,
  policy: FreePolicy,
  onDelta?: (text: string) => Promise<void>,
  probe?: RouteProbe,
  remainingMs?: () => number,
): Promise<FreeExecutionResponse> {
  const request = parseFreeExecutionRequest(value);
  const header = {
    version: FREE_EXECUTION.version,
    requestId: request.requestId,
    requestDigest: await freeExecutionDigest(request),
  };
  let observer: ReturnType<typeof sellerExecutionTelemetry>;
  let started = false;
  let receipt: ReturnType<typeof sellerReceiptObservation>;
  const streaming = Boolean(onDelta);
  try {
    checkSignal(signal);
    const verifiedAt = options.now();
    await verifyRequest(request, options, peer, signal, verifiedAt);
    observer = sellerExecutionTelemetry(request, options, streaming, probe);
    const messages = supportedInput(request, options);
    receipt = observeReceipt(options, request, header, streaming, verifiedAt);
    ready(options);
    const inputTokens = freeInputTokens(request, messages, options);
    const response = await runFreeAdmitted(
      policy,
      request,
      inputTokens,
      options,
      signal,
      async (window, confirm, held) => {
        const run = (generation = window, out?: WelcomeOutput) => {
          checkWelcomeStart(held, request, confirm);
          started = true;
          receipt?.started(inputTokens);
          return generateResponse(
            request,
            messages,
            inputTokens,
            header,
            held,
            generation,
            out ?? { onText: onDelta },
            observer,
            receipt,
          );
        };
        const response = options.welcome
          ? await serveWelcome(
              options.welcome,
              request,
              inputTokens,
              window,
              run,
              onDelta && { ...options, deliver: onDelta },
              remainingMs,
            )
          : await run();
        if (!response.result) return fail(FREE_EXECUTION_CODES.INTERNAL);
        // Before the policy finishes, so a sale is reported before its tokens return to the caps.
        finishSellerTelemetry(observer, request, response, started);
        return response;
      },
    );
    receipt?.finish(response);
    return response;
  } catch (error) {
    const response: FreeExecutionResponse = {
      ...header,
      error: executionFailure(error, signal),
    };
    finishSellerTelemetry(observer, request, response, started);
    receipt?.finish(response);
    return response;
  }
}
// An engine that stops after admission tells the buyer why and, on a stream, how much it delivered,
// as the buyer's verifier bounds it: at least one token for non-empty text, never more than its UTF-8
// bytes or maxTokens.
function cannotContinue(
  error: EngineError,
  meter: FreeMeter,
  maxTokens: number,
  deliveredText = '',
): never {
  const reason: FreeExecutionStopReason | undefined =
    ENGINE_ERROR_STOP_REASON[error.code];
  // A code outside the catalog is not a uniform engine failure; it stays a generic engine refusal.
  if (!reason) throw error;
  throw new FreeExecutionError(
    FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE,
    false,
    {
      reason,
      ...(deliveredText
        ? {
            delivered: {
              outputTokens: meter.delivered(deliveredText, maxTokens),
            },
          }
        : {}),
    },
  );
}

// One offer and its signed catalog, prepared by the caller; no configuration is read again.
export function prepareSellerFreeExecution(
  options: Omit<SellerFreeExecutionOptions, 'selection' | 'offer'> & {
    offer: SellerCatalogOffer;
    catalog: SignedPublicV2;
  },
) {
  if (options.offer.kind !== OFFER_PRICING_KINDS.FREE) return undefined;
  const record = options.catalog.record;
  if (record.kind !== PUBLIC_RECORD_KINDS.CATALOG)
    return fail(FREE_EXECUTION_CODES.INTERNAL);
  const listing = record.models.find(
    (model) => model.modelId === options.offer.modelId,
  );
  if (!listing) return fail(FREE_EXECUTION_CODES.INTERNAL);
  const selection = {
    modelId: listing.modelId,
    variant: listing.variant,
    quantization: listing.quantization,
  };
  const service = createSellerFreeExecution({
    ...options,
    offer: options.offer,
    selection,
  });
  // One offer, for lab acceptance and tests; the daemon serves its offer set through free-offers.
  return createSellerFreeRouter(() => [{ selection, service }]);
}

type ResponseHeader = Pick<
  FreeExecutionResponse,
  'version' | 'requestId' | 'requestDigest'
>;
async function generateResponse(
  request: FreeExecutionRequest,
  messages: readonly ToolChatMessage[],
  inputTokens: number,
  header: ResponseHeader,
  options: SellerFreeExecutionOptions,
  signal: AbortSignal,
  { onText, onFinalUsage, onRunningUsage }: WelcomeOutput,
  observer: ReturnType<typeof sellerExecutionTelemetry>,
  receipt: ReturnType<typeof sellerReceiptObservation>,
): Promise<FreeExecutionResponse> {
  const onDelta = observedOutput(onText, receipt, observer, signal);
  const streaming = onDelta
    ? createFreeStreamOutput(
        request,
        header,
        options.meter,
        inputTokens,
        signal,
        onDelta,
      )
    : undefined;
  const attempt = upstreamRequest(options, request.quote.offer.buyerNodeId);
  const uncounted = uncountedFreeAnswer(options, request.input, onRunningUsage);
  try {
    const result = await generateInference({
      engine: attempt?.engine ?? options.engine,
      cacheUsage: cacheUsageEnabled(request.quote.offer),
      ...(request.credit ? { reasoning: request.quote.offer.reasoning } : {}),
      input: { ...request.input, messages },
      inputTokens,
      meter: options.meter,
      contextTokens: options.model.contextTokens,
      signal,
      ...(streaming ? { onText: streaming.onText, onFinalUsage } : {}),
      ...(request.credit && { onRunningUsage: uncounted.onRunningUsage }),
      onCachedInput: uncounted.onCachedInput,
      cutReads: (tokens) => uncounted.reads(request.quote.offer, tokens),
      uncountedUsage: uncounted.usage,
      generated: (duration) => observer?.generated(duration),
    });
    checkSignal(signal);
    const { buyerNodeId } = request.quote.offer;
    const { reasoning: _private, ...answer } = result;
    const usage = creditUsage(options.meter, request, answer);
    if (uncounted.counted())
      options.estimate?.learn(buyerNodeId, request.input, answer, usage);
    streaming?.complete(result.text);
    receipt?.reasoning(result.usage.reasoningTokens);
    if (request.credit && !welcomeAnswer(result))
      return fail(FREE_EXECUTION_CODES.ENGINE);
    return parseFreeExecutionResponse({
      ...header,
      result: wireExecutionResult({ ...answer, usage }),
    });
  } catch (error) {
    if (!signal.aborted && refusesOptions(request.input, error, options.engine))
      return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
    if (error instanceof EngineError && !signal.aborted)
      return cannotContinue(
        error,
        options.meter,
        request.input.maxTokens,
        streaming?.delivered(),
      );
    throw error;
  } finally {
    streaming?.stop();
    attempt?.finish();
  }
}
