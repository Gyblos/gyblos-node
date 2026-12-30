import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSessionTerminal,
  entryDeposit,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  UnsentChannelRequestError,
  verifyUnsentPoolQuote,
  type StartChannelWork,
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
import type { ReleaseTurn } from './channel-reconcile-job-freed';
import { idleRelease } from './channel-reconcile-job-idle';
import { bounded } from './operation';
import {
  newSessionTerms,
  openingTerms,
  replacementConfigured,
} from './session-policy';
import { checkDoubt, settleDoubt } from './session-pool-doubt';
import { catalog, manager, type PoolState } from './session-pool-state';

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
  waitsForReleases: boolean,
  authorize: StartChannelWork = (work) => work(),
) {
  const { releases } = state.admission;
  const id = quote.offer.nodeId;
  for (let looks = 1; ; looks++) {
    const checked = state.admission.checksOverlap();
    const released = waitsForReleases && releases.overlap(id);
    try {
      return await fundedTerms(state, quote, signal, {
        authorize,
        released: false,
      });
    } catch (error) {
      const freeing = released && released();
      if (!heldByCheck(error) || !(checked() || freeing)) throw error;
      if (looks === BATCH_SESSION_DEFAULTS.balanceLooks) throw error;
      if (freeing) {
        await bounded(releases.ended(id), signal);
        continue;
      }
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

async function fundedTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  turn: ReleaseTurn,
): Promise<QuotedTerms> {
  const { nodeId, requestId } = quote.offer;
  state.admission.releases.freed.follow(
    state.options.question?.(requestId),
    nodeId,
  );
  const result = await quotedTerms(state, quote, signal, turn);
  if (!('release' in result)) return result;
  await result.release();
  return fundedTerms(state, quote, signal, { ...turn, released: true });
}

function heldOpening<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  stored: BatchPoolEntry['stored'],
) {
  const openingHeld =
    !!stored?.notCreated &&
    state.options.now() - stored.lastActivity <
      BATCH_SESSION_DEFAULTS.openingHeldMs;
  return { openingHeld };
}

interface QuotedTerms {
  terms: PaymentSessionTerms;
  fresh: boolean;
  quoted: PaymentSessionTerms;
  openingHeld: boolean;
}

function reach(entry: BatchPoolEntry, { depositAtomic }: PaymentSessionTerms) {
  if (entry.stored?.openingPending || entry.stored?.empty) return entry.terms;
  const held = entryDeposit(entry);
  const most = BigInt(held) > BigInt(depositAtomic) ? held : depositAtomic;
  return { ...entry.terms, depositAtomic: most };
}

async function quotedTerms<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  turn: ReleaseTurn,
): Promise<QuotedTerms | { release: () => Promise<void> }> {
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
    const unopened =
      lapsed || !!stored?.notCreated || !!stored?.openingReturned;
    if (unopened) await closeCached(state.managers, quote.offer.nodeId);
    const fresh =
      !existing ||
      unopened ||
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
    const { terms: proposed, shortfall } =
      fresh && !renewing
        ? await openingTerms(state, pool, quote, signal)
        : {
            terms: newSessionTerms(
              quote,
              state.options.policy,
              state.options.now(),
            ),
          };
    const release =
      shortfall &&
      idleRelease(state, pool, quote, signal, manager, shortfall, turn);
    if (release) return { release };
    const terms = fresh ? proposed : existing.terms;
    const quoted = renewing || fresh ? proposed : reach(existing, proposed);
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
    return { terms, fresh, quoted, ...heldOpening(state, stored) };
  }, signal);
}
