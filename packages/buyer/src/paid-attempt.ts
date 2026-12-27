import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import {
  CutQuestionError,
  DeclinedEndedChannel,
  DeclinedEngineFailure,
  DeclinedExpiredQuote,
  ExpiredFundedQuoteError,
  UnopenedQuoteError,
  UnsentChannelPeerError,
} from '@gyblos/node/batch-buyer';
import {
  InsufficientWalletBalanceError,
  PaidBuyerError,
} from '@gyblos/node/buyer-paid-error';
import {
  limitPrices,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import {
  UnsentSellerBusyError,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  PROTOCOL_ERROR_CODES,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  settleConfirmedListing,
  type GuardedWinner,
  type ListingGuard,
} from './confirmed-listing';
import {
  ERROR_DIAGNOSTICS,
  PAID_REQUOTE_DIAGNOSTICS,
  type ErrorDiagnosticCode,
} from './constants';
import { errorDiagnostic } from './diagnostics';
import { limitedSelect } from './engine-rests';
import { FreeSelectionFailure } from './free-execution';
import { RefusedOptionsError } from './option-refusals';
import { UNOPENED_QUOTE_RETRIES } from './requote-constants';
import { refuseMaxRise, sameTerms } from './requote-terms';
import { classifyPaidError } from './session-errors';
import { RetiredSellerChannel } from './session-retirement';
import { refusePriceRise } from './session-seller-choice';
import {
  FundedChannelShortfallError,
  sellerRefusal,
} from './usable-channel-choice';

interface PricedWinner {
  nodeId: string;
  quote: { offer: { prices: TokenPricesV2 } };
}

type RouteSelect<Winner> = (
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  route: BuyerRouteSelection,
) => Promise<Winner>;

type EngineRest = (
  nodeId: string,
  unpriced: boolean,
) => Promise<AbortSignal | undefined>;

export async function requotedPaidAttempt<Winner extends { nodeId: string }, T>(
  run: (winner: Winner, requoted: boolean) => Promise<T>,
  winner: Winner,
  requote: (winner: Winner, limit?: AbortSignal) => Promise<Winner>,
  diagnostics?: DiagnosticSink,
  waitsTurn?: (busy: UnsentSellerBusyError) => Promise<boolean>,
  engineRest?: EngineRest,
): Promise<T> {
  const renewed = async (unopened: number): Promise<T> =>
    attempt(await requote(winner).catch(fundedRequoteFailure), unopened, true);
  const reopened = async (
    refusal: DeclinedEndedChannel | CutQuestionError | DeclinedEngineFailure,
    unopened: number,
    requoted = false,
    limit?: AbortSignal,
  ): Promise<T> => {
    try {
      return await attempt(await requote(winner, limit), unopened, requoted);
    } catch (failure) {
      if (waitableBusy(failure) && (await waitsTurn?.(failure)))
        return reopened(refusal, unopened, requoted);
      if (
        refusal instanceof DeclinedEngineFailure &&
        failure instanceof ExpiredFundedQuoteError
      )
        return engineFailed(refusal, unopened, requoted, true);
      throw receivedBefore(refusal, failure);
    }
  };
  const engineFailed = async (
    refusal: DeclinedEngineFailure,
    unopened: number,
    requoted: boolean,
    unpriced: boolean,
  ): Promise<T> => {
    if (unopened === UNOPENED_QUOTE_RETRIES) throw refusal;
    const limit = await engineRest?.(refusal.nodeId, unpriced);
    if (!limit) throw refusal;
    return reopened(refusal, unopened + 1, requoted, limit);
  };
  const attempt = async (
    current: Winner,
    unopened: number,
    requoted: boolean,
  ): Promise<T> => {
    try {
      return await run(current, requoted);
    } catch (error) {
      if (error instanceof CutQuestionError) {
        if (unopened === UNOPENED_QUOTE_RETRIES) throw error.failure;
        return reopened(error, unopened + 1, requoted);
      }
      if (error instanceof DeclinedEngineFailure)
        return engineFailed(error, unopened, requoted, false);
      if (requoted) {
        if (waitableBusy(error) && (await waitsTurn?.(error)))
          return renewed(unopened);
        return requotedAttemptFailure(diagnostics, error, current.nodeId);
      }
      if (error instanceof DeclinedEndedChannel) {
        if (unopened === UNOPENED_QUOTE_RETRIES) throw error;
        return reopened(error, unopened + 1);
      }
      if (requotable(error))
        return renewed(unopened).catch((failure: unknown) => {
          throw receivedBefore(error, failure);
        });
      if (
        !(error instanceof UnopenedQuoteError) ||
        unopened === UNOPENED_QUOTE_RETRIES
      )
        throw error;
      const next = await requote(winner).catch(unopenedFailure(error.nodeId));
      return attempt(next, unopened + 1, false);
    }
  };
  return attempt(winner, 0, false);
}

const waitableBusy = (error: unknown): error is UnsentSellerBusyError =>
  error instanceof UnsentSellerBusyError && error.waitable;

const droppedOptions = (error: unknown) =>
  error instanceof RefusedOptionsError && error.droppable;

const requotable = (error: unknown) =>
  error instanceof ExpiredFundedQuoteError ||
  error instanceof DeclinedExpiredQuote ||
  droppedOptions(error);

const unopenedFailure =
  (nodeId: string) =>
  (failure: unknown): never => {
    throw failure instanceof ExpiredFundedQuoteError
      ? new UnopenedQuoteError(nodeId)
      : failure;
  };

function requotedAttemptFailure(
  diagnostics: DiagnosticSink | undefined,
  error: unknown,
  nodeId: string,
): never {
  reportRequoteFailure(
    diagnostics,
    PAID_REQUOTE_DIAGNOSTICS.phases.ATTEMPT,
    error,
  );
  throw terminalRequoteError(error, nodeId);
}

function receivedBefore(first: unknown, failure: unknown): unknown {
  if (
    !(first instanceof DeclinedExpiredQuote || droppedOptions(first)) ||
    !classifyPaidError(failure)?.neverSent
  )
    return failure;
  return first instanceof CutQuestionError ? first.failure : first;
}

export function terminalRequoteError(error: unknown, nodeId: string): unknown {
  if (error instanceof InsufficientWalletBalanceError)
    return new FundedChannelShortfallError(error.shortfall);
  if (error instanceof UnopenedQuoteError)
    return new ExpiredFundedQuoteError(error.code);
  if (waitableBusy(error))
    return error.unreached
      ? new UnsentChannelPeerError(nodeId)
      : new BuyerRoutingError(BUYER_ROUTING_CODES.BUSY);
  if (
    error instanceof UnsentSellerBusyError ||
    error instanceof RetiredSellerChannel ||
    (error instanceof UnsentLongRequestError && error.nodeId === nodeId) ||
    sellerRefusal(error, nodeId)
  )
    return new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, nodeId);
  return error;
}

function fundedRequoteFailure(error: unknown): never {
  throw error instanceof UnsentSellerBusyError
    ? new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED)
    : error;
}

function requoteFailure(error: unknown): unknown {
  if (error instanceof InsufficientWalletBalanceError)
    return new FundedChannelShortfallError(error.shortfall);
  if (
    error instanceof UnsentSellerBusyError ||
    (error instanceof UnsentSellerChoiceError &&
      (error.code === SESSION_CODES.PRICE_CHANGED ||
        error.code === SESSION_CODES.BINDING))
  )
    return error;
  return new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
}

type RequotePhase =
  (typeof PAID_REQUOTE_DIAGNOSTICS.phases)[keyof typeof PAID_REQUOTE_DIAGNOSTICS.phases];
type RequoteCode =
  | (typeof SESSION_CODES)[keyof typeof SESSION_CODES]
  | (typeof PAID_EXECUTION_CODES)[keyof typeof PAID_EXECUTION_CODES]
  | ErrorDiagnosticCode;

function reportRequoteFailure(
  sink: DiagnosticSink | undefined,
  phase: RequotePhase,
  error: unknown,
) {
  const codes: readonly RequoteCode[] = [
    ...Object.values(SESSION_CODES),
    ...Object.values(PAID_EXECUTION_CODES),
    ...Object.values(PROTOCOL_ERROR_CODES),
    ...Object.values(ERROR_DIAGNOSTICS),
  ];
  createDiagnostics({
    component: PAID_REQUOTE_DIAGNOSTICS.component,
    operation: PAID_REQUOTE_DIAGNOSTICS.operation,
    phases: Object.values(PAID_REQUOTE_DIAGNOSTICS.phases),
    codes,
    sink,
  })
    .start()
    .report({
      phase,
      code: requoteCode(error),
      cause: diagnosticCause(error),
    });
}

function requoteCode(error: unknown): RequoteCode {
  try {
    if (
      error instanceof PaymentSessionError ||
      error instanceof BatchChannelError
    )
      return error.code;
    return errorDiagnostic(error);
  } catch {
    return ERROR_DIAGNOSTICS.UNKNOWN;
  }
}

export function requotedPrice<Winner extends PricedWinner>(
  confirmed: TokenPricesV2,
  next: Winner,
): Winner {
  refusePriceRise(next.nodeId, confirmed, next.quote.offer.prices);
  return next;
}

const UNBOUNDED_PRICE_CEILINGS = {
  inputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
  outputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
};

async function refuseRepricedRise<Winner extends BuyerQuoteWinner>(
  reread: RouteSelect<Winner>,
  signal: AbortSignal,
  previous: Winner,
  error: unknown,
  diagnostics: DiagnosticSink | undefined,
  limit: AbortSignal,
): Promise<void> {
  if (
    error instanceof FreeSelectionFailure &&
    error.decision.code === SELLER_SELECTION_CODES.PINNED_REJECTED
  ) {
    const next = await reread(new Set(), limit, {
      pinnedNodeId: previous.nodeId,
      waitingFor: previous.nodeId,
      priceCeilings: UNBOUNDED_PRICE_CEILINGS,
      maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
    }).catch((failure: unknown) => {
      signal.throwIfAborted();
      if (
        failure instanceof UnsentSellerChoiceError &&
        failure.code === SESSION_CODES.PRICE_CHANGED
      )
        throw failure;
      reportRequoteFailure(
        diagnostics,
        PAID_REQUOTE_DIAGNOSTICS.phases.REREAD,
        failure,
      );
      return undefined;
    });
    signal.throwIfAborted();
    if (next?.nodeId === previous.nodeId)
      requotedPrice(limitPrices(previous), next);
  }
}

export function paidRequote<Winner extends BuyerQuoteWinner>(
  select: RouteSelect<Winner>,
  signal: AbortSignal,
  sellerChoice: boolean,
  unresolved: (nodeId: string) => Promise<boolean>,
  diagnostics?: DiagnosticSink,
  reread: RouteSelect<Winner> = select,
  authorizedCeilings?: TokenPricesV2,
): (previous: Winner, limit?: AbortSignal) => Promise<Winner> {
  const ask = limitedSelect(select, signal);
  return async (previous, limit = signal) => {
    if (await bounded(unresolved(previous.nodeId), signal))
      throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
    const next = await ask(new Set(), limit, {
      pinnedNodeId: previous.nodeId,
      waitingFor: previous.nodeId,
      priceCeilings: authorizedCeilings ?? UNBOUNDED_PRICE_CEILINGS,
      maxAtomic: previous.quote.offer.maxAtomic,
    }).catch(async (error: unknown) => {
      signal.throwIfAborted();
      reportRequoteFailure(
        diagnostics,
        PAID_REQUOTE_DIAGNOSTICS.phases.SELECT,
        error,
      );
      if (!sellerChoice)
        await refuseRepricedRise(
          limitedSelect(reread, signal),
          signal,
          previous,
          error,
          diagnostics,
          limit,
        );
      throw requoteFailure(error);
    });
    sameTerms(previous, next);
    refuseMaxRise(previous, next);
    const { raisedFrom } = previous;
    const kept = raisedFrom ? { ...next, raisedFrom } : next;
    return sellerChoice
      ? kept
      : requotedPrice(authorizedCeilings ?? limitPrices(previous), kept);
  };
}

export function settleAnswer(
  guard: ListingGuard | undefined,
  winner: GuardedWinner,
) {
  return async <Answer>(answer: Answer): Promise<Answer> => {
    if (guard) await settleConfirmedListing(guard, winner);
    return answer;
  };
}
