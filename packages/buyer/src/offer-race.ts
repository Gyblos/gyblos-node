// Races already selected candidates before authorization, preserving exact-level priority.
// No payment, transport retries, persistence or seller selection belongs here.
import { tokenPricesOf } from '@gyblos/core/promo-codes';
import { levelRank, type SellerCandidate } from '@gyblos/core/seller-selection';
import { REQUEST_TIMING } from '@gyblos/node/request-timing-constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { timedStep } from '@gyblos/runtime/request-timing';

import { BUYER_SELECTION } from './constants';
import type { BuyerSelectionConfig } from './selection-config';

export interface WinningQuote {
  candidate: SellerCandidate;
  quote: SignedOfferV2;
}
export const markUnlisted = <Winner extends { nodeId: string }>(
  { unlisted }: Pick<BuyerSelectionConfig, 'unlisted'>,
  winner: Winner,
) =>
  unlisted?.has(winner.nodeId)
    ? { ...winner, unlisted: true as const }
    : winner;
export const withListedPrices = <Winner>(
  winner: Winner,
  { candidate }: WinningQuote,
) => ({ ...winner, listedPrices: tokenPricesOf(candidate.listing) });
export class QuoteTimeout extends Error {}
interface RaceRun {
  request: (
    candidate: SellerCandidate,
    signal: AbortSignal,
  ) => Promise<SignedOfferV2>;
  controller: AbortController;
  preferMs?: number;
  preferred?: SellerCandidate;
  unanswered: Set<SellerCandidate>;
  unresolved: Set<SellerCandidate>;
  finished: boolean;
  best?: WinningQuote;
  grace?: ReturnType<typeof setTimeout>;
  finish: (winner?: WinningQuote) => void;
}
const tier = (candidate: SellerCandidate) =>
  candidate.downgrade ? levelRank(candidate.reasoning) : Infinity;
function hold(run: RaceRun, winner: WinningQuote) {
  const { candidate } = winner;
  const held = run.best && tier(run.best.candidate);
  if (
    held === undefined ||
    tier(candidate) > held ||
    (tier(candidate) === held && candidate === run.preferred)
  )
    run.best = winner;
}
function settle(run: RaceRun) {
  const { best, preferred } = run;
  if (!best) return run.unanswered.size ? undefined : run.finish();
  const level = tier(best.candidate);
  if ([...run.unresolved].some((candidate) => tier(candidate) > level))
    return run.unanswered.size ? undefined : run.finish();
  if (
    preferred === undefined ||
    !run.unanswered.has(preferred) ||
    tier(preferred) !== level
  )
    return run.finish(best);
  run.grace ??= setTimeout(
    () => run.finish(run.best),
    run.preferMs ?? BUYER_SELECTION.preferMs,
  );
}
function raceOne(candidate: SellerCandidate, run: RaceRun) {
  void Promise.resolve()
    .then(() => run.request(candidate, run.controller.signal))
    .then(
      (quote) => {
        run.unresolved.delete(candidate);
        hold(run, { candidate, quote });
      },
      (error) => {
        // A refusal is a free preauthorization failure, never a paid retry.
        if (!(error instanceof QuoteTimeout)) run.unresolved.delete(candidate);
      },
    )
    .then(() => {
      run.unanswered.delete(candidate);
      if (!run.finished) settle(run);
    });
}
export function raceControlOffers(
  candidates: readonly SellerCandidate[],
  request: (
    candidate: SellerCandidate,
    signal: AbortSignal,
  ) => Promise<SignedOfferV2>,
  options: {
    signal?: AbortSignal;
    windowMs?: number;
    // Called once, before the race resolves, with the candidates still unanswered when the window closed.
    onExpired?: (pending: readonly SellerCandidate[]) => void;
    // The seller that served this conversation before, whose prompt cache may still be warm: another
    // exact quote waits up to `preferMs` for it, and its own quote wins at once.
    preferred?: string;
    preferMs?: number;
  } = {},
): Promise<WinningQuote | undefined> {
  return timedStep(
    {
      phase: REQUEST_TIMING.phases.QUOTE_WINNER,
      failed: (winner) => winner === undefined,
    },
    () => raceOffers(candidates, request, options),
  );
}
function raceOffers(
  candidates: readonly SellerCandidate[],
  request: (
    candidate: SellerCandidate,
    signal: AbortSignal,
  ) => Promise<SignedOfferV2>,
  options: NonNullable<Parameters<typeof raceControlOffers>[2]>,
): Promise<WinningQuote | undefined> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const unanswered = new Set(candidates);
    const preferred = candidates.find(
      (item) => item.nodeId === options.preferred,
    );
    const run: RaceRun = {
      request: (candidate, signal) =>
        timedStep(
          {
            phase: REQUEST_TIMING.phases.QUOTE,
            index: candidates.indexOf(candidate) + 1,
          },
          () => request(candidate, signal),
        ),
      controller,
      preferMs: options.preferMs,
      preferred,
      unanswered,
      unresolved: new Set(candidates),
      finished: false,
      finish: (winner?: WinningQuote) => {
        if (run.finished) return;
        run.finished = true;
        clearTimeout(timer);
        clearTimeout(run.grace);
        options.signal?.removeEventListener('abort', abort);
        controller.abort();
        resolve(winner);
      },
    };
    const abort = () => run.finish();
    // A timed-out exact candidate is still unresolved: never choose a buffered downgrade then.
    const timer = setTimeout(() => {
      // A quote waiting for the preferred seller ends the race as the first quote did before: the sellers
      // still silent are let go, not cooled down.
      if (!run.finished && !run.grace) options.onExpired?.([...unanswered]);
      run.finish(run.grace && run.best);
    }, options.windowMs ?? BUYER_SELECTION.windowMs);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted || !unanswered.size) return run.finish();
    for (const candidate of candidates) raceOne(candidate, run);
  });
}
