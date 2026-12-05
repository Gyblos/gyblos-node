import { MIXTURE_REVIEW, PROBE_BAYES } from './constants';
import type { Enrolled } from './probe-selection';

type Round = readonly (string | null)[];
type Odds = (word: string) => number;
const sum = (values: number[]) =>
  values.reduce((total, value) => total + value, 0);

export function mixtureOdds(
  genuine: Enrolled,
  sibling: Enrolled,
  question: number,
): Odds {
  const arms = [genuine.counts[question]!, sibling.counts[question]!];
  const words = [
    ...new Set(arms.flatMap((distribution) => [...distribution.counts.keys()])),
  ];
  const byWord = new Map(words.map((word, i) => [word, i]));
  const counts = arms.map((distribution) => [
    ...words.map((word) => distribution.counts.get(word) ?? 0),
    0,
  ]);
  const pooled = counts[0]!.map((count, i) => count + counts[1]![i]!);
  const priorTotal = sum(pooled) + PROBE_BAYES.halfCount * pooled.length;
  function predictiveScore(candidate: number) {
    return sum(
      counts.map((arm, j) =>
        sum(
          arm.map((count, i) => {
            if (!count) return 0;
            const heldPrior =
              (pooled[i]! - 1 + PROBE_BAYES.halfCount) / (priorTotal - 1);
            return (
              count *
              Math.log(
                (count - 1 + candidate * heldPrior) /
                  (arms[j]!.total - 1 + candidate),
              )
            );
          }),
        ),
      ),
    );
  }
  let strength: number = MIXTURE_REVIEW.concentrations[0];
  let best = -Infinity;
  for (const candidate of MIXTURE_REVIEW.concentrations) {
    const score = predictiveScore(candidate);
    if (score > best) {
      best = score;
      strength = candidate;
    }
  }
  const odds = pooled.map((count, i) => {
    const prior = (strength * (count + PROBE_BAYES.halfCount)) / priorTotal;
    return (
      (counts[1]![i]! + prior) /
      (arms[1]!.total + strength) /
      ((counts[0]![i]! + prior) / (arms[0]!.total + strength))
    );
  });
  return (word) => odds[byWord.get(word) ?? words.length]!;
}

function curve(round: Round, odds: Odds[], direction: number) {
  const changes = round.map((word, question) =>
    word === null
      ? 0
      : (direction === 1 ? odds[question]!(word) : 1 / odds[question]!(word)) -
        1,
  );
  return Array.from({ length: MIXTURE_REVIEW.fractions }, (_, j) =>
    sum(
      changes.map((delta) =>
        Math.log1p(((j + 1) / MIXTURE_REVIEW.fractions) * delta),
      ),
    ),
  );
}

const integrated = (logWeights: number[]) => {
  const max = Math.max(...logWeights);
  return (
    max +
    Math.log(sum(logWeights.map((x) => Math.exp(x - max))) / logWeights.length)
  );
};

export function mixtureTail(
  rows: Round[],
  controls: Round[],
  odds: Odds[],
  direction: number,
  swaps: Uint8Array,
) {
  const observed = Array<number>(MIXTURE_REVIEW.fractions).fill(0);
  let matched = 0;
  const differences = rows.map((row, roundIndex) => {
    const control = controls[roundIndex]!;
    const mask = row.map(
      (word, question) => word !== null && control[question] != null,
    );
    matched += mask.filter(Boolean).length;
    const sellerCurve = curve(
      row.map((word, question) => (mask[question] ? word : null)),
      odds,
      direction,
    );
    const controlCurve = curve(
      control.map((word, question) => (mask[question] ? word : null)),
      odds,
      direction,
    );
    return sellerCurve.map((x, i) => {
      observed[i] = observed[i]! + x;
      return controlCurve[i]! - x;
    });
  });
  if (matched < rows.length * odds.length * MIXTURE_REVIEW.minimumMatched)
    return 1;
  const threshold = integrated(observed) - MIXTURE_REVIEW.tieTolerance;
  let atLeast = 1;
  for (
    let permutation = 0;
    permutation < MIXTURE_REVIEW.permutations;
    permutation++
  ) {
    const simulated = [...observed];
    for (const [roundIndex, delta] of differences.entries()) {
      if (swaps[permutation * rows.length + roundIndex]! & 1) {
        for (const [i, x] of delta.entries()) simulated[i] = simulated[i]! + x;
      }
    }
    if (integrated(simulated) >= threshold) atLeast++;
  }
  return atLeast / (MIXTURE_REVIEW.permutations + 1);
}

export function mixtureFraction(rows: Round[], odds: Odds[]) {
  const logs = Array<number>(MIXTURE_REVIEW.fractions + 1).fill(0);
  let valid = 0;
  for (const row of rows) {
    valid += row.filter((word) => word !== null).length;
    curve(row, odds, 1).forEach((logWeight, i) => {
      logs[i + 1] = logs[i + 1]! + logWeight;
    });
  }
  const max = Math.max(...logs);
  if (
    valid < rows.length * odds.length * MIXTURE_REVIEW.minimumMatched ||
    max - Math.min(...logs) < MIXTURE_REVIEW.tieTolerance
  )
    return null;
  const weights = logs.map((logWeight) => Math.exp(logWeight - max));
  return (
    sum(weights.map((w, i) => (w * i) / MIXTURE_REVIEW.fractions)) /
    sum(weights)
  );
}
