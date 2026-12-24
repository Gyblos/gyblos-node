// Prerequisites for the buyer's authenticated channel host and verified session quotes.
import { INFERENCE_REQUEST_LIMITS } from '@gyblos/config';
import { chainForMint } from '@gyblos/config/chain';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import { recountSessionInput } from '@gyblos/core/session-input';
import { ensureModelTokenizer, modelTokenizer } from '@gyblos/node/artifacts';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import type { BuyerPayer } from '@gyblos/node/buyer-payer';
import type { QuestionBound } from '@gyblos/node/buyer-routing';
import {
  buyerExpiredWithdraw,
  buyerSessionPoolChain,
} from '@gyblos/node/buyer-session-chain';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { bounded } from '@gyblos/node/operation';
import type { RpcFetch } from '@gyblos/node/request-timing';
import type { RoleConfig } from '@gyblos/node/roles';
import type { BuyerSessionBackend } from '@gyblos/node/session-backend';
import {
  sessionTerms,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import {
  batchFail,
  verifyBatchQuote,
  withBatchOutputLimit,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  REASONING_LEVELS,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import type {
  SignedOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import type {
  ChatTokenizer,
  MeterFor,
  RecountTokenizer,
} from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  matchesPinnedTokenizerMetering,
  pinnedTokenizer,
  usesPinnedTokenizer,
} from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';
import type { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import type { PriceDrop } from './confirmed-listing';
import {
  FREE_BUYER_STARTUP,
  isFreeAtomic,
  PAID_BUYER_HTTP_MS,
} from './constants';
import type { BuyerSessionAccess } from './free-http';
import { refuse } from './free-startup';
import type { ListingPrior } from './listing-record';
import type { PromoNotice } from './promo-notice';
import type { ConfirmedListing } from './selection-config';
import type { SellerFailureReporter } from './seller-failures';
import { unsentSessionPreflight } from './session-errors';

export function checkPaidSellerRequest(
  request: SellerRequest,
  role: RoleConfig,
  quote?: SignedOfferV2,
) {
  if (request.maxTokens > INFERENCE_REQUEST_LIMITS.maxOutputTokens)
    refuse(FREE_BUYER_STARTUP.MAX_TOKENS);
  if (
    request.reasoning !== REASONING_LEVELS.OFF ||
    request.lowestReasoning !== null
  )
    refuse(FREE_BUYER_STARTUP.REASONING);
  if (
    request.network !== chainForMint(role.mint).caip2 ||
    request.asset !== role.mint
  )
    refuse(FREE_BUYER_STARTUP.PAID_NETWORK);
  // Any model can be bought on declared usage, except one this buyer can recount: a recounted quote needs
  // the pinned tokenizer, and a recountable model is never bought on the seller's word.
  if (
    quote &&
    !matchesPinnedTokenizerMetering(
      quote.offer.meteringMode,
      quote.offer.selection.modelId,
    )
  )
    refuse(FREE_BUYER_STARTUP.PAID_MODEL);
  if (quote)
    checkPaidSellerRequest(
      {
        ...request,
        selection: quote.offer.selection,
        reasoning: quote.offer.reasoning,
        network: quote.offer.network,
        asset: quote.offer.mint,
      },
      role,
    );
}

export async function tokenizer(
  modelId: string = MODEL_IDS.QWEN3_0_6B,
): Promise<RecountTokenizer> {
  try {
    return await modelTokenizer(process.env, modelId);
  } catch {
    return refuse(FREE_BUYER_STARTUP.TOKENIZER);
  }
}

export { endpointToken } from './startup-refusal';

export interface BuyerStartupOptions {
  recoveryOnly?: boolean;
  buyerAccessToken?: () => string | undefined;
  sessionAccess?: BuyerSessionAccess;
  onRequestTiming?: (timing: DiagnosticTiming) => void;
  observeSettlement?: BuyerSessionBackend['observe'];
  channelClock?: () => number;
  observeChannel?: import('./channel-reconcile-observer').ObserveChannel;
  rpcFetch?: RpcFetch;
  desktopChosenPrices?: boolean;
  recordListing?: (
    listing: ConfirmedListing,
    prior?: ListingPrior,
  ) => Promise<unknown>;
  readListings?: () => Promise<readonly ConfirmedListing[]>;
  acceptPriceChange?: boolean;
  autoPriceCeilings?: boolean;
  allowPinnedMargin?: boolean;
  onPriceDrop?: (drop: PriceDrop) => void;
  onOpeningProgress?: (progress: OpeningProgress) => void;
  onSellerBusy?: () => void;
  onSellerWait?: (queueId: string, busy: boolean) => void;
  preparePaidTokenizer?: boolean;
  telemetry?: import('@gyblos/protocol/telemetry').TelemetrySink;
  pool?: (
    role: RoleConfig,
    depositLimitAtomic: string | undefined,
  ) => Promise<BatchBuyerPool>;
  payer?: BuyerPayer;
  bind?: typeof bindEndpoint;
  port?: number;
  onSellerFailure?: SellerFailureReporter;
  pinnedNodeId?: string;
  automaticChannels?: boolean;
  prepareChannel?: boolean;
  onPreparationFailure?: (reason: string) => void;
  explainSellerRefusal?: boolean;
  explainRefusal?: <Result>(
    run: () => Promise<Result>,
    signal: AbortSignal,
  ) => Promise<Result>;
  noteSellerFailure?: SellerFailureReporter;
  onPromo?: (notice: PromoNotice) => void;
  // Tests inject a tokenizer; the default loads the pinned one from the home.
  meter?: (modelId: string) => Promise<ChatTokenizer>;
}

export type BuyerRuntimePorts = Pick<
  BuyerStartupOptions,
  | 'onRequestTiming'
  | 'onSellerWait'
  | 'buyerAccessToken'
  | 'sessionAccess'
  | 'recoveryOnly'
  | 'rpcFetch'
>;

export function sessionChains(options: BuyerStartupOptions) {
  return {
    pool:
      options.pool ??
      ((role: RoleConfig, depositLimitAtomic: string | undefined) =>
        buyerSessionPoolChain(
          role,
          depositLimitAtomic,
          options.payer,
          options.rpcFetch,
        )),
    withdraw: (role: RoleConfig) =>
      options.pool ? undefined : buyerExpiredWithdraw(role, options.payer),
  };
}

function supportsChat(meter: RecountTokenizer): meter is ChatTokenizer {
  return 'chat' in meter && typeof meter.chat === 'function';
}

function missingMeter(): ChatTokenizer {
  const missing = () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  return { input: missing, chat: missing, count: missing };
}

type MeterLoader = (modelId: string) => Promise<ChatTokenizer>;
export interface SessionMeter {
  (modelId?: string): Promise<ChatTokenizer>;
  meterFor: MeterFor;
}

function meterKey(modelId: string) {
  return pinnedTokenizer(modelId)?.meteringProfile ?? modelId;
}

export function sessionMeter(
  maxAtomic: string,
  options: BuyerStartupOptions,
  defaultModelId: string | (() => string) = MODEL_IDS.QWEN3_0_6B,
): SessionMeter {
  const defaultModel =
    typeof defaultModelId === 'function'
      ? defaultModelId
      : () => defaultModelId;
  const load =
    options.meter ??
    ((modelId: string) =>
      options.preparePaidTokenizer
        ? ensureModelTokenizer(process.env, modelId)
        : tokenizer(modelId));
  const ready = new Map<string, Promise<ChatTokenizer>>();
  const resolved = new Map<string, ChatTokenizer>();
  const get = (modelId?: string) => {
    const selected = modelId ?? defaultModel();
    const key = meterKey(selected);
    const cached = ready.get(key);
    if (cached) return cached;
    const loading = Promise.resolve()
      .then(() => load(selected))
      .catch(() => {
        // This boundary only loads a local metering prerequisite and precedes channel preparation.
        throw new PaidBuyerError(PAID_BUYER_CODES.TOKENIZER);
      })
      .then((meter) => {
        if (!supportsChat(meter))
          return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
        resolved.set(key, meter);
        return meter;
      })
      .catch((error: unknown) => {
        if (ready.get(key) === loading) ready.delete(key);
        throw error;
      });
    ready.set(key, loading);
    return loading;
  };
  if (
    options.preparePaidTokenizer &&
    maxAtomic !== '0' &&
    usesPinnedTokenizer(defaultModel())
  )
    void get().catch(() => {});
  return Object.assign(get, {
    meterFor: (modelId: string, mode: ControlMeteringMode) => {
      if (!matchesPinnedTokenizerMetering(mode, modelId))
        batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      if (mode === CONTROL_METERING_MODES.DECLARED) return missingMeter();
      const meter = resolved.get(meterKey(modelId));
      if (!meter) batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      return meter;
    },
  });
}

// A seller chosen in the desktop is known to be paid. Load before asking it for a short-lived quote.
export async function prepareChosenMeter(
  load: MeterLoader,
  signal: AbortSignal,
  modelId: string = MODEL_IDS.QWEN3_0_6B,
) {
  signal.throwIfAborted();
  if (!usesPinnedTokenizer(modelId)) return undefined;
  return unsentSessionPreflight(load(modelId), signal);
}

// A declared quote is checked by bytes, so its preflight never needs the meter; one that reaches it anyway
// is refused rather than counted.
const NO_METER = {
  chat: () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED),
  output: () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED),
};

export function createSessionPreflight(
  load: MeterLoader,
  policy: BuyerSessionPolicy,
  peer: () => string,
  payer?: BuyerPayer,
) {
  const check = async (
    quote: SignedOfferV2,
    input: Parameters<typeof recountSessionInput>[1],
  ) => {
    if (
      !matchesPinnedTokenizerMetering(
        quote.offer.meteringMode,
        quote.offer.selection.modelId,
      )
    )
      batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
    await payer?.();
    // Only a recounted quote needs the pinned tokenizer; a declared one is bounded by bytes.
    const meter =
      quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED
        ? undefined
        : await load(quote.offer.selection.modelId);
    recountSessionInput(quote, input, meter ?? NO_METER);
    const now = Date.now();
    await verifyBatchQuote(
      quote,
      sessionTerms(quote, policy, now),
      peer(),
      now,
    );
  };
  return (
    quote: SignedOfferV2,
    input: Parameters<typeof recountSessionInput>[1],
    signal: AbortSignal,
  ) => unsentSessionPreflight(check(quote, input), signal);
}

export async function checkDesktopPool(
  manager: {
    reconcileNow(
      seller: string | undefined,
      signal: AbortSignal,
    ): Promise<void>;
  },
  busy: () => boolean,
) {
  if (busy()) return sessionFail(SESSION_CODES.BUSY);
  await manager.reconcileNow(
    undefined,
    AbortSignal.timeout(PAID_BUYER_HTTP_MS),
  );
}

export function questionBoundFor(load: MeterLoader) {
  return (input: FreeExecutionBuildInput, modelId: string): QuestionBound => ({
    maxTokens: withBatchOutputLimit(input).maxTokens,
    inputTokens: async () => {
      if (!usesPinnedTokenizer(modelId))
        return DECLARED_METER.chat(input.messages, input.tools);
      const meter = await bounded(
        load(modelId),
        AbortSignal.timeout(PAID_BUYER_HTTP_MS),
      ).catch(() => undefined);
      if (!meter) return sessionFail();
      return meter.chat(input.messages, input.tools, input.toolChoice);
    },
  });
}

export function pickMaximumAtomic(
  request: Pick<
    SellerRequest,
    'maxAtomic' | 'maxTokens' | 'reasoning' | 'priceCeilings'
  >,
  listing?: TokenPricesV2,
) {
  if (
    isFreeAtomic(request.maxAtomic) ||
    request.reasoning !== REASONING_LEVELS.OFF
  )
    return request.maxAtomic;
  const prices = listing
    ? {
        inputAtomicPerMtok: listing.inputAtomicPerMtok,
        outputAtomicPerMtok: listing.outputAtomicPerMtok,
      }
    : request.priceCeilings;
  const maxTokens = withBatchOutputLimit({
    maxTokens: request.maxTokens,
  }).maxTokens;
  return questionMaximumAtomic(0, maxTokens, prices, request.maxAtomic);
}
