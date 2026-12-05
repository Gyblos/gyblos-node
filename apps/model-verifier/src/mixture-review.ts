import { randomBytes } from 'node:crypto';

import { MIXTURE_REVIEW, PROBE_SCREEN, PROBE_SIGNALS } from './constants';
import { mixtureFraction, mixtureOdds, mixtureTail } from './mixture-evidence';
import { askProbe, inconclusive, screenPanel } from './probe-observation';
import type { ProbeProfile } from './probe-profile';
import type { Enrolled } from './probe-selection';
import type { VerifiedSeller } from './verify';

function controls({ profile }: Enrolled, probes: number[]) {
  return profile.rounds
    .slice(
      PROBE_SCREEN.fitRounds,
      PROBE_SCREEN.fitRounds + MIXTURE_REVIEW.rounds,
    )
    .map((row) => probes.map((question) => row[question] ?? null));
}

export async function reviewMixture(
  profiles: ProbeProfile[],
  seller: VerifiedSeller,
  outputTokens: (text: string) => number,
) {
  const { probes, target, siblings } = screenPanel(
    profiles,
    seller.selection,
    MIXTURE_REVIEW.width,
  );
  if (
    probes.length < MIXTURE_REVIEW.width ||
    [...target, ...siblings].some(
      (reference) =>
        reference.profile.rounds.length <
        PROBE_SCREEN.fitRounds + MIXTURE_REVIEW.rounds,
    )
  )
    return inconclusive(0, probes);
  const heldOut = new Map(
    [...target, ...siblings].map((ref) => [ref, controls(ref, probes)]),
  );
  const insufficient = (ref: Enrolled) =>
    heldOut
      .get(ref)!
      .reduce(
        (n, row) => n + row.filter((answer) => answer !== null).length,
        0,
      ) <
    MIXTURE_REVIEW.rounds * probes.length * MIXTURE_REVIEW.minimumMatched;
  if (target.some(insufficient) && siblings.some(insufficient))
    return inconclusive(0, probes);
  const swaps = randomBytes(
    MIXTURE_REVIEW.permutations * MIXTURE_REVIEW.rounds,
  );
  const rows: (string | null)[][] = [];
  let queries = 0;
  for (let round = 0; round < MIXTURE_REVIEW.rounds; round++) {
    const row: (string | null)[] = [];
    for (const question of probes) {
      const { answer, failure } = await askProbe(
        seller,
        question,
        outputTokens,
        ++queries,
      );
      if (failure) return { ...inconclusive(queries, probes), ...failure };
      row.push(answer);
    }
    rows.push(row);
  }
  let genuineP = 0;
  let siblingP = 0;
  let fractionEstimate: number | null = null;
  for (const genuine of target) {
    for (const sibling of siblings) {
      const odds = probes.map((question) =>
        mixtureOdds(genuine, sibling, question),
      );
      genuineP = Math.max(
        genuineP,
        mixtureTail(rows, heldOut.get(genuine)!, odds, 1, swaps),
      );
      siblingP = Math.max(
        siblingP,
        mixtureTail(rows, heldOut.get(sibling)!, odds, -1, swaps),
      );
      if (target.length === 1 && siblings.length === 1)
        fractionEstimate = mixtureFraction(rows, odds);
    }
  }
  const signal =
    genuineP <= PROBE_SCREEN.alpha
      ? PROBE_SIGNALS.REVIEW
      : siblingP <= PROBE_SCREEN.alpha
        ? PROBE_SIGNALS.COMPATIBLE
        : PROBE_SIGNALS.INCONCLUSIVE;
  return { signal, queries, probes, genuineP, siblingP, fractionEstimate };
}
