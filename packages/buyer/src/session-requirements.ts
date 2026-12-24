// Prerequisites for the buyer's authenticated channel host and verified session quotes.
import { INFERENCE_REQUEST_LIMITS } from '@gyblos/config';
import { chainForMint } from '@gyblos/config/chain';
import { reservedInputTokens } from '@gyblos/core/input-reserve';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import { recountSessionInput } from '@gyblos/core/session-input';
import { ensureModelTokenizer, modelTokenizer } from '@gyblos/node/artifacts';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import type { BuyerPayer } from '@gyblos/node/buyer-payer';
import type { QuestionBound } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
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
  BATCH_CHANNEL,
  batchFail,
  requiresLongInput,
  verifyBatchQuote,
  withBatchOutputLimit,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type {
  SignedOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import type { ChatTokenizer, RecountTokenizer } from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';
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
  if (quote) {
    const recounted =
      quote.offer.meteringMode === CONTROL_METERING_MODES.RECOUNTED;
    const recountable = usesPinnedTokenizer(quote.offer.selection.modelId);
    if (recounted !== recountable) refuse(FREE_BUYER_STARTUP.PAID_MODEL);
  }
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

export async function tokenizer(): Promise<RecountTokenizer> {
  try {
    return await modelTokenizer();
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
  meter?: () => Promise<RecountTokenizer>;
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

// One verified meter per buyer process. A paid desktop policy starts preparation without delaying
// the listener or unrelated free requests. The first paid preflight shares any download in progress.
export function sessionMeter(maxAtomic: string, options: BuyerStartupOptions) {
  const load =
    options.meter ??
    (options.preparePaidTokenizer ? ensureModelTokenizer : tokenizer);
  let ready: Promise<ChatTokenizer> | undefined;
  const get = () => {
    ready ??= Promise.resolve()
      .then(load)
      .catch(() => {
        // This boundary only loads a local metering prerequisite and precedes channel preparation.
        throw new PaidBuyerError(PAID_BUYER_CODES.TOKENIZER);
      })
      .then((meter) => {
        if (!supportsChat(meter))
          return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
        return meter;
      })
      .catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
    return ready;
  };
  if (options.preparePaidTokenizer && maxAtomic !== '0')
    void get().catch(() => {});
  return get;
}

// A seller chosen in the desktop is known to be paid. Load before asking it for a short-lived quote.
export async function prepareChosenMeter(
  load: ReturnType<typeof sessionMeter>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await unsentSessionPreflight(load(), signal);
}

// A declared quote is checked by bytes, so its preflight never needs the meter; one that reaches it anyway
// is refused rather than counted.
const NO_METER = {
  chat: () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED),
  output: () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED),
};

export function createSessionPreflight(
  load: ReturnType<typeof sessionMeter>,
  policy: BuyerSessionPolicy,
  peer: () => string,
  payer?: BuyerPayer,
) {
  const check = async (
    quote: SignedOfferV2,
    input: Parameters<typeof recountSessionInput>[1],
  ) => {
    await payer?.();
    // Only a recounted quote needs the pinned tokenizer; a declared one is bounded by bytes.
    const meter =
      quote.offer.meteringMode === CONTROL_METERING_MODES.DECLARED
        ? undefined
        : await load();
    recountSessionInput(quote, input, meter ?? NO_METER);
    const now = Date.now();
    await verifyBatchQuote(
      quote,
      sessionTerms(quote, policy, now),
      peer(),
      now,
    );
    return meter;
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

export function questionBoundFor(load: ReturnType<typeof sessionMeter>) {
  return (input: FreeExecutionBuildInput, modelId: string): QuestionBound => ({
    maxTokens: withBatchOutputLimit(input).maxTokens,
    ...(requiresLongInput(input) && {
      longInput: { refusedBy: new Set<string>() },
    }),
    inputTokens: async () => {
      if (!usesPinnedTokenizer(modelId))
        return reservedInputTokens(
          input,
          DECLARED_METER.chat(input.messages, input.tools),
        );
      const meter = await bounded(
        load(),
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
  const maxTokens = Math.min(
    request.maxTokens,
    BATCH_CHANNEL.standardOutputTokens,
  );
  return questionMaximumAtomic(0, maxTokens, prices, request.maxAtomic);
}
