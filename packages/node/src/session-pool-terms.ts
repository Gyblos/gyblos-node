import { batchSessionTerminal } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  UnsentChannelRequestError,
  verifyUnsentPoolQuote,
} from './buyer-channel-prepare';
import {
  InsufficientWalletBalanceError,
  UnsentBalanceFreeingError,
} from './buyer-paid-error';
import { checkPoolBudget, sellerRow } from './buyer-pool-admission';
import {
  admitReturningSeller,
  closeCached,
  returnableSeller,
} from './buyer-pool-return';
import { openingWithRelease } from './channel-reconcile-job-idle';
import { bounded } from './operation';
import { newSessionTerms, replacementConfigured } from './session-policy';
import { catalog, manager, type PoolState } from './session-pool-state';

type Unresolved<Remote extends BatchDestination> = (
  state: PoolState<Remote>,
) => Promise<boolean>;

function heldByCheck(error: unknown) {
  return (
    error instanceof InsufficientWalletBalanceError ||
    (error instanceof UnsentBalanceFreeingError &&
      error.cause instanceof PaymentSessionError &&
      error.cause.code === SESSION_CODES.BUSY)
  );
}

export async function poolTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  unresolved: Unresolved<Remote>,
) {
  while (true) {
    const checked = state.admission.checksOverlap();
    try {
      return await quotedTerms(state, quote, signal, unresolved);
    } catch (error) {
      if (!heldByCheck(error) || !checked()) throw error;
      const window = AbortSignal.any([
        signal,
        AbortSignal.timeout(state.operationMs),
      ]);
      await bounded(state.admission.checksEnded(), window).catch(() => {
        signal.throwIfAborted();
        throw error;
      });
    }
  }
}

function quotedTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  unresolved: Unresolved<Remote>,
) {
  return state.admission.serial(async () => {
    if (await unresolved(state)) return sessionFail(state.admission.reason());
    signal.throwIfAborted();
    const pool = await catalog(state);
    const existing = await sellerRow(pool, quote, state);
    const stored = existing?.stored;
    const retired =
      state.options.retired?.(stored?.snapshot.channelId ?? '') === true;
    const lapsed =
      !!existing &&
      stored?.empty === true &&
      state.options.now() >= existing.terms.expiresAt;
    if (lapsed) await closeCached(state.managers, quote.offer.nodeId);
    const fresh =
      !existing ||
      !!stored?.notCreated ||
      !!stored?.openingReturned ||
      lapsed ||
      (!retired &&
        returnableSeller(existing) &&
        (await admitReturningSeller(state.options, quote, state.managers)));
    if (
      existing &&
      stored?.openingPending &&
      !fresh &&
      state.options.now() >= existing.terms.expiresAt
    )
      await manager(state, existing).checkOpening(signal);
    const renewing =
      (retired || stored?.settledPartial === true) &&
      replacementConfigured(state.options.policy);
    const proposed =
      fresh && !renewing
        ? await openingWithRelease(state, pool, quote, signal, manager)
        : newSessionTerms(quote, state.options.policy, state.options.now());
    const terms = fresh ? proposed : existing.terms;
    const quoted = renewing ? proposed : terms;
    await verifyUnsentPoolQuote(
      quote,
      quoted,
      state.options.endpoint.id().toString(),
      state.options.now(),
    );
    if (
      !renewing &&
      (((batchSessionTerminal(stored) || retired) && !fresh) ||
        (state.options.now() >= terms.expiresAt && !stored?.openingPending))
    ) {
      const cause = new PaymentSessionError(SESSION_CODES.CLOSED);
      throw new UnsentChannelRequestError(terms.sellerNodeId, cause);
    }
    await checkPoolBudget(
      state.options.policy,
      pool,
      fresh ? undefined : existing,
      terms,
      signal,
    );
    return { terms, fresh, quoted };
  }, signal);
}
