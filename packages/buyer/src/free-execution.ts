// Orchestrates free quote execution with failover to another seller: before the prompt may have been
// sent, and, when resending is allowed, after it was sent as long as no visible text reached the client.
// Selection and I/O are injected; this module never authorizes payments or records content.
import { createHmac, randomBytes } from 'node:crypto';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import type { BuyerReceiptEvidence } from '@gyblos/node/receipts';
import {
  markRequestDispatch,
  markRequestFirstText,
  markRequestLastByte,
  markRequestWinner,
} from '@gyblos/node/request-timing';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type {
  ModelSelection,
  SignedOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import {
  buildFreeExecutionRequest,
  type FreeExecutionBuildInput,
  type FreeExecutionRequest,
  type FreeExecutionResult,
} from '@gyblos/protocol/free-execution';
import { inferenceNeedsTools } from '@gyblos/protocol/inference';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';
import type { DispatchPath } from '@gyblos/transport-iroh/types';

import type { IndexListing } from './confirmed-listing';
import { FREE_BUYER, FREE_BUYER_CODES, PAID_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat';
import type { RouteContext } from './free-context';
import { buyerReceiptObservation } from './free-receipts';
import {
  buyerExecutionTelemetry,
  buyerUnserved,
  completeBuyerTelemetry,
  failBuyerTelemetry,
} from './free-telemetry';
import * as turns from './free-turn';
import { answerClock, heldQuestion } from './held-question';
import {
  estimatedInputTokens,
  fittedAnswer,
  tooLongForFree,
} from './input-size';
import type { ListingRenewal } from './listing-renewal';
import { questionSent, told, type RoutedModel } from './model-routes';
import type { SelectionDecision } from './selection';
import type { StaticControlSeller } from './selection-config';

export class FreeSelectionFailure extends Error {
  // retryAt: when no seller is left because every one failed recently, the earliest cooldown end.
  constructor(
    readonly decision: Exclude<SelectionDecision, { ok: true }>,
    readonly retryAt?: number,
    readonly detail?: string,
  ) {
    super(decision.code);
    this.name = 'FreeSelectionFailure';
  }
}
// A free request asks for zero prices, so "price above budget" only says that no free seller is available
// now (cooling down, busy or gone) while a paid one is: it is reported as no candidates, keeping when a
// cooling seller may be tried again. Only free execution applies it; a paid budget refusal is untouched.
export function freeSelectionError(error: unknown) {
  return error instanceof FreeSelectionFailure &&
    error.decision.code === SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET
    ? new FreeSelectionFailure(
        { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
        error.retryAt,
      )
    : error;
}
export interface FreeWinner {
  nodeId: string;
  quote: SignedOfferV2;
  // How to reach a seller found only in the index (open discovery); configured sellers are looked up.
  seller?: StaticControlSeller;
  listedPrices?: TokenPricesV2;
  promoAccepted?: boolean;
  unlisted?: true | undefined;
  listed?: readonly IndexListing[];
  indexPartial?: boolean;
}

export interface FreeBuyerDependencies {
  receipt?: (
    winner: FreeWinner,
    evidence: BuyerReceiptEvidence,
    signal: AbortSignal,
  ) => Promise<void>;
  receiptNow?: () => number;
  telemetry?: {
    sink: TelemetrySink;
    buyerNodeId: string;
    selection: ModelSelection;
    now?: () => number;
  };
  conversationKey?: ReturnType<typeof createConversationKey>;
  resendAfterSend?: boolean;
  enter?(): () => void;
  // Hands a selected seller back once this request is done with it (free requests side by side).
  done?(winner: FreeWinner): void;
  // `needs.tools`: only a seller that serves tools may win; `needs.inputTokens`: the estimated input size,
  // which a seller too slow to read it refuses; `needs.model`: the routed model to quote;
  // `needs.conversation`: a digest of the conversation's opening, to go back to the seller that served it.
  select(
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    needs?: {
      tools?: boolean;
      inputTokens?: number;
      model?: RoutedModel;
      conversation?: string;
      renewal?: ListingRenewal;
      hold?: (() => () => void) | undefined;
    },
  ): Promise<FreeWinner>;
  renewal?: (model?: RoutedModel) => ListingRenewal;
  // The context every eligible seller of a routed model accepts, from verified catalogs; undefined when
  // none is known. Never quotes or sends a prompt.
  contextTokens?: RouteContext;
  execute(
    winner: FreeWinner,
    request: FreeExecutionRequest,
    signal: AbortSignal,
    onDelta?: (text: string) => Promise<void>,
    beforeExecute?: (path: DispatchPath) => void,
  ): Promise<FreeExecutionResult>;
}
export async function executeBuyerFree(
  input: FreeExecutionBuildInput,
  dependencies: FreeBuyerDependencies,
  external?: AbortSignal,
  onDelta?: (text: string) => Promise<void>,
  model?: RoutedModel,
) {
  if (tooLongForFree(input)) throw conversationTooLong();
  const release = dependencies.enter?.();
  const clock = answerClock(FREE_BUYER.requestMs, external);
  try {
    const { signal } = clock;
    const excluded = new Set<string>();
    // The failure of a seller that already had the prompt: when no other seller can take it, or time
    // runs out, the client sees that failure, not a later selection's.
    let resent: FreeClientError | undefined;
    let unfit = false;
    let fitted = false;
    const lost = turns.lostPlaces();
    const renewal = dependencies.renewal?.(model);
    const hold = heldQuestion(model?.dispatch, renewal?.wait, clock);
    while (!signal.aborted) {
      const winner = await dependencies
        .select(lost.excluding(excluded), signal, {
          tools: inferenceNeedsTools(input),
          inputTokens: estimatedInputTokens(input),
          ...(model ? { model } : {}),
          conversation: dependencies.conversationKey?.(input, model),
          ...(renewal ? { renewal } : {}),
          hold,
        })
        .catch(async (error) => {
          if (!resent && (await renewal?.turn(error, signal, told(model)))) {
            lost.askAgain();
            return undefined;
          }
          throw selectionEnd(
            error,
            resent ?? lost.answer(),
            unfit && !fitted,
            () => {
              if (signal.aborted) return;
              buyerUnserved(dependencies, Boolean(onDelta), model?.selection);
            },
          );
        });
      if (!winner) continue;
      try {
        signal.throwIfAborted();
        if (excluded.has(winner.nodeId) && !lost.returns(winner.nodeId))
          throw noSeller();
        excluded.add(winner.nodeId);
        const result = await attemptSelectedFree(
          input,
          dependencies,
          winner,
          signal,
          onDelta,
          () => questionSent(model?.dispatch),
          dependencies.resendAfterSend === true && lost.mayResend(),
        );
        if (result instanceof Unfit) {
          unfit = true;
          continue;
        }
        fitted = true;
        if (turns.notTaken(result)) {
          lost.lose(result, winner.nodeId, renewal?.wait);
        } else if (result instanceof Resent) {
          resent = result.error;
          lost.resent();
        } else if (result) return result;
      } finally {
        dependencies.done?.(winner);
      }
    }
    throw resent ?? lost.answer() ?? noSeller();
  } finally {
    clock.close();
    release?.();
  }
}

// Every other seller taken by requests side by side: busy, so the client may try again.
// Local occupancy is not a network failure; retain request-local model telemetry.
function selectionEnd(
  error: unknown,
  sent: FreeClientError | undefined,
  unfit: boolean,
  unserved: () => void,
) {
  const busy =
    error instanceof FreeBuyerError && error.code === FREE_BUYER_CODES.BUSY;
  if (sent && (!busy || turns.placeTaken(sent))) return sent;
  const cooling =
    error instanceof FreeSelectionFailure && error.retryAt !== undefined;
  if (unfit && !busy && !cooling) return conversationTooLong();
  if (!busy) unserved();
  return freeSelectionError(error);
}

// A conversation is known by its model, system text and first user message, which every later turn
// repeats. Only a digest is retained in routing metadata; its secret belongs to this buyer lifecycle.
// This does not protect conversation contents or the secret from a live process-memory compromise.
const SECRET_BYTES = 32;
export function createConversationKey() {
  const secret = randomBytes(SECRET_BYTES);
  return (input: FreeExecutionBuildInput, model?: RoutedModel) => {
    const system = input.messages.find((message) => message.role === 'system');
    const first = input.messages.find((message) => message.role === 'user');
    return createHmac('sha256', secret)
      .update(
        JSON.stringify([
          model?.selection ?? null,
          system?.content ?? null,
          first?.content ?? null,
        ]),
      )
      .digest('hex');
  };
}

// Returned, with the seller's failure, when the prompt was sent to a seller that failed before any visible
// text: another seller may take the whole request again.
class Resent {
  constructor(readonly error: FreeClientError) {}
}
class Unfit {}
const noSeller = () => new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
export const conversationTooLong = () =>
  new FreeClientError(FREE_EXECUTION_CODES.LIMIT, false);
// Failures after sending that another seller can fix: the seller dropped (the connection broke) or
// stalled (this buyer's own timeout). Both count against that seller (free-memory.ts `sellerFault`).
// An error the seller itself answered is not resent: a refusal (busy, caps) would let a seller read
// prompts it never serves without paying for it, and an engine failure may be the request's own and
// would repeat on every seller. A client that left is not a seller failure.
function resendable(error: FreeClientError) {
  return (
    !error.consumerFailure &&
    !error.remote &&
    (error.ioFailure || error.code === FREE_EXECUTION_CODES.TIMEOUT)
  );
}

// Caller owns the request admission, deadline and exclusion set; this never selects another seller.
export async function executeSelectedBuyerFree(
  input: FreeExecutionBuildInput,
  dependencies: FreeBuyerDependencies,
  winner: FreeWinner,
  signal: AbortSignal,
  onDelta?: (text: string) => Promise<void>,
  beforeExecute?: (path: DispatchPath) => void,
  onUnfit?: () => void,
  onResend?: (error: FreeClientError) => void,
  onUnreached?: (nodeId: string) => void,
): Promise<FreeExecutionResult | undefined> {
  const result = await attemptSelectedFree(
    input,
    dependencies,
    winner,
    signal,
    onDelta,
    beforeExecute,
    onResend !== undefined,
  );
  if (result instanceof Unfit) {
    onUnfit?.();
    return undefined;
  }
  if (result instanceof turns.TakenPlace) throw result;
  if (result instanceof turns.Unreached) {
    onUnreached?.(winner.nodeId);
    return undefined;
  }
  if (result instanceof Resent) {
    onResend?.(result.error);
    return undefined;
  }
  return result;
}

// As executeSelectedBuyerFree; with `resend`, a Resent also means the prompt was sent but the seller
// failed before any visible text, so another seller may take the whole request again.
async function attemptSelectedFree(
  input: FreeExecutionBuildInput,
  dependencies: FreeBuyerDependencies,
  winner: FreeWinner,
  signal: AbortSignal,
  onDelta: ((text: string) => Promise<void>) | undefined,
  beforeExecute: ((path: DispatchPath) => void) | undefined,
  resend: boolean,
): Promise<FreeExecutionResult | Resent | Unfit | turns.NotTaken | undefined> {
  if (turns.withReasoning(winner.quote)) throw noSeller();
  const maxTokens = fittedAnswer(input, winner.quote.offer);
  if (maxTokens === undefined) return new Unfit();
  const request = buildFreeExecutionRequest(
    winner.quote,
    maxTokens === input.maxTokens ? input : { ...input, maxTokens },
  );
  const observer = buyerExecutionTelemetry(
    request,
    dependencies,
    Boolean(onDelta),
  );
  observer?.received();
  const receipt = buyerReceiptObservation(dependencies, Boolean(onDelta));
  let delivered = false;
  let visible = false;
  let answered = false;
  markRequestWinner();
  const dispatch = (path: DispatchPath) => {
    markRequestDispatch(path);
    beforeExecute?.(path);
  };
  const emit = onDelta
    ? async (text: string) => {
        signal.throwIfAborted();
        delivered = true;
        if (text) visible = true;
        if (text && !answered) {
          answered = true;
          markRequestFirstText();
        }
        receipt?.text(text);
        await onDelta(text);
        signal.throwIfAborted();
        if (text) observer?.firstToken();
      }
    : undefined;
  try {
    const result = await dependencies.execute(
      winner,
      request,
      signal,
      emit,
      dispatch,
    );
    signal.throwIfAborted();
    markRequestLastByte(answered);
    completeBuyerTelemetry(observer, request, result);
    await receipt?.finish(winner, request, result, signal);
    return result;
  } catch (error) {
    failBuyerTelemetry(observer, error, signal, delivered);
    if (!(error instanceof FreeClientError) || signal.aborted) throw error;
    if (!error.sent && !delivered) return turns.unsentOutcome(error);
    if (dependencies.resendAfterSend && !delivered && turns.placeTaken(error))
      return new turns.TakenPlace(winner.nodeId, error);
    if (resend && !visible && resendable(error)) return new Resent(error);
    throw error;
  }
}

export function selectionExhausted(
  error: unknown,
  failedSend?: FreeClientError,
) {
  return (
    (error instanceof FreeSelectionFailure &&
      (failedSend !== undefined || error.retryAt === undefined)) ||
    (error instanceof FreeBuyerError &&
      error.code === FREE_BUYER_CODES.UNAVAILABLE) ||
    (error instanceof PaidBuyerError &&
      error.code === PAID_BUYER_CODES.UNAVAILABLE)
  );
}
export function unfitOutcome(error: unknown, failedSend?: FreeClientError) {
  return selectionExhausted(error, failedSend)
    ? (failedSend ?? conversationTooLong())
    : error;
}
