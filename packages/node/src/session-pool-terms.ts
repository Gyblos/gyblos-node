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
import { checkPoolBudget, sellerRow } from './buyer-pool-admission';
import {
  admitReturningSeller,
  closeCached,
  returnableSeller,
} from './buyer-pool-return';
import { openingWithRelease } from './channel-reconcile-job-idle';
import { bounded } from './operation';
import { newSessionTerms, replacementConfigured } from './session-policy';
import { checkDoubt, settleDoubt } from './session-pool-doubt';
import { catalog, manager, type PoolState } from './session-pool-state';

export async function poolTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const id = quote.offer.nodeId;
  if (await bounded(settleDoubt(state, id), signal))
    return sessionFail(state.admission.reason(id));
  return state.admission.serial(async () => {
    await checkDoubt(state, id);
    signal.throwIfAborted();
    const pool = await catalog(state);
    const existing = await sellerRow(pool, quote, state);
    const stored = existing?.stored;
    const returnable = returnableSeller(existing);
    const retired =
      !returnable &&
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
      (returnable &&
        (await admitReturningSeller(state.options, quote, state.managers)));
    if (
      existing &&
      stored?.openingPending &&
      !fresh &&
      state.options.now() >= existing.terms.expiresAt
    )
      await manager(state, existing).checkOpening(signal);
    const renewing = retired && replacementConfigured(state.options.policy);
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
