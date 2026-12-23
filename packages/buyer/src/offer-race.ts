// Races already selected candidates before authorization, preserving exact-level priority.
// No payment, transport retries, persistence or seller selection belongs here.
import { tokenPricesOf } from '@gyblos/core/promo-codes';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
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
  finished: boolean;
  pending: number;
  exactPending: number;
  lower?: WinningQuote;
  other?: WinningQuote;
  grace?: ReturnType<typeof setTimeout>;
  finish: (winner?: WinningQuote) => void;
  waitsFor: (candidate: SellerCandidate) => boolean;
}
function raceOne(candidate: SellerCandidate, run: RaceRun) {
  let failure: unknown;
  void Promise.resolve()
    .then(() => run.request(candidate, run.controller.signal))
    .then(
      (quote) => {
        if (run.finished) return;
        const winner = { candidate, quote };
        if (!candidate.downgrade && run.waitsFor(candidate)) {
          if (!run.other) {
            run.other = winner;
            run.grace = setTimeout(
              () => run.finish(run.other),
              run.preferMs ?? BUYER_SELECTION.preferMs,
            );
          }
          return;
        }
        if (!candidate.downgrade) return run.finish(winner);
        run.lower ??= winner;
      },
      (error) => {
        // A refusal is a free preauthorization failure, never a paid retry.
        failure = error;
      },
    )
    .then(() => {
      run.unanswered.delete(candidate);
      if (run.finished) return;
      run.pending--;
      if (!candidate.downgrade && !(failure instanceof QuoteTimeout))
        run.exactPending--;
      // The preferred seller refused or failed: the quote that waited for it wins.
      if (run.other && candidate === run.preferred) run.finish(run.other);
      else if (!run.exactPending && (run.other ?? run.lower))
        run.finish(run.other ?? run.lower);
      else if (!run.pending) run.finish();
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
    // Only an exact-level preferred seller is waited for: a lower level one could not win anyway.
    const preferred = candidates.find(
      (item) => item.nodeId === options.preferred && !item.downgrade,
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
      finished: false,
      pending: candidates.length,
      exactPending: candidates.filter((item) => !item.downgrade).length,
      finish: (winner?: WinningQuote) => {
        if (run.finished) return;
        run.finished = true;
        clearTimeout(timer);
        clearTimeout(run.grace);
        options.signal?.removeEventListener('abort', abort);
        controller.abort();
        resolve(winner);
      },
      waitsFor: (candidate) =>
        preferred !== undefined &&
        candidate !== preferred &&
        unanswered.has(preferred),
    };
    const abort = () => run.finish();
    // A timed-out exact candidate is still unresolved: never choose a buffered downgrade then.
    const timer = setTimeout(() => {
      // A quote waiting for the preferred seller ends the race as the first quote did before: the sellers
      // still silent are let go, not cooled down.
      if (!run.finished && !run.other) options.onExpired?.([...unanswered]);
      run.finish(run.other);
    }, options.windowMs ?? BUYER_SELECTION.windowMs);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted || !run.pending) return run.finish();
    for (const candidate of candidates) raceOne(candidate, run);
  });
}
