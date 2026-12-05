import {
  PROBE_BAYES,
  PROBE_METHODS,
  PROBE_SCREEN,
  PROBE_SIGNALS,
  type ProbeMethod,
} from './constants';
import { empiricalBayesRatio } from './probe-bayes';
import { askProbe, inconclusive, screenPanel } from './probe-observation';
import type { ProbeProfile } from './probe-profile';
import type { Enrolled } from './probe-selection';
import type { VerifiedSeller } from './verify';

export { parseProbePanel } from './probe-panel';
export { readProbeProfile } from './probe-input';
export { parseProbeProfile, probePoolDigest } from './probe-profile';

export { reviewMixture } from './mixture-review';

type Score = (answers: readonly string[]) => number;

function nativeScore({ counts }: Enrolled, probes: number[]): Score {
  return (answers) =>
    probes.reduce(
      (value, q, i) => value * (1 + (counts[q]?.counts.get(answers[i]!) ?? 0)),
      1,
    );
}

function calibrate({ profile }: Enrolled, probes: number[], score: Score) {
  const scores: number[] = [];
  for (const row of profile.rounds.slice(PROBE_SCREEN.fitRounds)) {
    const answers = probes.map((i) => row[i]);
    if (answers.every((answer): answer is string => typeof answer === 'string'))
      scores.push(score(answers));
  }
  return { score, scores };
}

function tail(
  { score, scores }: ReturnType<typeof calibrate>,
  answers: string[],
  tieTolerance: number,
) {
  const observed = score(answers);
  return (
    (1 + scores.filter((value) => value <= observed + tieTolerance).length) /
    (1 + scores.length)
  );
}

export async function screenProbes(
  profiles: ProbeProfile[],
  seller: VerifiedSeller,
  outputTokens: (text: string) => number,
  method: ProbeMethod = PROBE_METHODS.NATIVE,
) {
  const { target, siblings, probes } = screenPanel(profiles, seller.selection);
  if (probes.length < PROBE_SCREEN.minimumQueries)
    return inconclusive(0, probes);
  const ratio =
    method === PROBE_METHODS.EMPIRICAL_BAYES
      ? empiricalBayesRatio(target, siblings, probes)
      : undefined;
  const genuineCalibration = target.map((ref) =>
    calibrate(ref, probes, ratio ?? nativeScore(ref, probes)),
  );
  const siblingCalibration = siblings.map((ref) =>
    calibrate(
      ref,
      probes,
      ratio ? (answers) => -ratio(answers) : nativeScore(ref, probes),
    ),
  );
  if (
    [...genuineCalibration, ...siblingCalibration].some(
      (item) => item.scores.length < PROBE_SCREEN.minimumCalibration,
    )
  )
    return inconclusive(0, probes);
  const answers: string[] = [];
  for (const index of probes) {
    const query = answers.length + 1;
    const { answer, failure } = await askProbe(
      seller,
      index,
      outputTokens,
      query,
    );
    if (failure) return { ...inconclusive(query, probes), ...failure };
    if (!answer) return inconclusive(query, probes);
    answers.push(answer);
  }
  return classify(
    genuineCalibration,
    siblingCalibration,
    probes,
    answers,
    ratio ? PROBE_BAYES.logTieTolerance : 0,
  );
}

function classify(
  genuineCalibration: ReturnType<typeof calibrate>[],
  siblingCalibration: ReturnType<typeof calibrate>[],
  probes: number[],
  answers: string[],
  tieTolerance: number,
) {
  const genuineP = Math.max(
    ...genuineCalibration.map((item) => tail(item, answers, tieTolerance)),
  );
  const siblingP = Math.max(
    ...siblingCalibration.map((item) => tail(item, answers, tieTolerance)),
  );
  const genuine = genuineP > PROBE_SCREEN.alpha;
  const sibling = siblingP > PROBE_SCREEN.alpha;
  const signal =
    genuine === sibling
      ? PROBE_SIGNALS.INCONCLUSIVE
      : genuine
        ? PROBE_SIGNALS.COMPATIBLE
        : PROBE_SIGNALS.REVIEW;
  return { signal, queries: answers.length, probes, genuineP, siblingP };
}
