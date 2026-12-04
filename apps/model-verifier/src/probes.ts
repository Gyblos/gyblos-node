import {
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
  PROBE_SCREEN,
  PROBE_SIGNALS,
} from './constants';
import { PUBLISHED_PROBES } from './probe-pool';
import { category, type ProbeProfile } from './probe-profile';
import { sellerFailure, type VerifiedSeller } from './verify';

export { readProbeProfile } from './probe-input';
export { parseProbeProfile, probePoolDigest } from './probe-profile';

function training(profile: ProbeProfile) {
  return PUBLISHED_PROBES.map((_, index) => {
    const counts = new Map<string, number>();
    for (const row of profile.rounds.slice(0, PROBE_SCREEN.fitRounds)) {
      const answer = row[index];
      if (!answer) return null;
      counts.set(answer, (counts.get(answer) ?? 0) + 1);
    }
    return counts;
  });
}
type Enrolled = { profile: ProbeProfile; counts: ReturnType<typeof training> };

function divergence(left: Map<string, number>, right: Map<string, number>) {
  let result = 0;
  for (const answer of new Set([...left.keys(), ...right.keys()])) {
    const p = (left.get(answer) ?? 0) / PROBE_SCREEN.fitRounds;
    const q = (right.get(answer) ?? 0) / PROBE_SCREEN.fitRounds;
    const mean = (p + q) / 2;
    result +=
      ((p ? p * Math.log(p / mean) : 0) + (q ? q * Math.log(q / mean) : 0)) / 2;
  }
  return result;
}

function utility(index: number, target: Enrolled[], siblings: Enrolled[]) {
  let separation = Infinity;
  let drift = 0;
  for (const left of target) {
    const first = left.counts[index];
    if (!first) return 0;
    for (const right of siblings) {
      const second = right.counts[index];
      if (!second) return 0;
      separation = Math.min(separation, divergence(first, second));
    }
    for (const right of target) {
      const second = right.counts[index];
      if (!second) return 0;
      drift = Math.max(drift, divergence(first, second));
    }
  }
  return separation - drift;
}

function conformity(
  counts: Enrolled['counts'],
  probes: number[],
  answers: readonly (string | null)[],
) {
  let score = 0;
  for (const [position, index] of probes.entries()) {
    const answer = answers[position];
    if (!answer) return -Infinity;
    score += Math.log1p(counts[index]?.get(answer) ?? 0);
  }
  return score;
}

function calibrate({ profile, counts }: Enrolled, probes: number[]) {
  const scores = profile.rounds
    .slice(PROBE_SCREEN.fitRounds)
    .map((row) =>
      conformity(
        counts,
        probes,
        probes.map((index) => row[index] ?? null),
      ),
    )
    .filter(Number.isFinite);
  return { counts, scores };
}

function tail(
  { scores, counts }: ReturnType<typeof calibrate>,
  probes: number[],
  answers: string[],
) {
  const observed = conformity(counts, probes, answers);
  return (
    (1 + scores.filter((value) => value <= observed).length) /
    (1 + scores.length)
  );
}

export async function screenProbes(
  profiles: ProbeProfile[],
  seller: VerifiedSeller,
  outputTokens: (text: string) => number,
) {
  const inconclusive = (queries: number, probes: number[]) => ({
    signal: PROBE_SIGNALS.INCONCLUSIVE,
    queries,
    probes,
  });
  const { modelId, variant, quantization } = seller.selection;
  if (profiles.length > PROBE_SCREEN.maxProfiles)
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
  if (
    profiles.some((left) =>
      profiles.some(
        (right) =>
          left.digest === right.digest && left.modelId !== right.modelId,
      ),
    )
  )
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
  const enrolled = profiles.map((profile) => ({
    profile,
    counts: training(profile),
  }));
  const target = enrolled.filter(({ profile }) => profile.modelId === modelId);
  const siblings = enrolled.filter(
    ({ profile }) => profile.modelId !== modelId,
  );
  if (
    variant !== null ||
    !target.some(
      ({ profile }) =>
        !profile.thinking &&
        profile.quantization === quantization?.toLowerCase(),
    ) ||
    !siblings.some(({ profile }) => !profile.thinking)
  )
    return inconclusive(0, []);
  const probes = PUBLISHED_PROBES.map((_, index) => ({
    index,
    value: utility(index, target, siblings),
  }))
    .filter((item) => item.value > 0)
    .sort((left, right) => right.value - left.value || left.index - right.index)
    .slice(0, PROBE_SCREEN.queries)
    .map((item) => item.index);
  if (probes.length < PROBE_SCREEN.minimumQueries)
    return inconclusive(0, probes);
  const genuineCalibration = target.map((item) => calibrate(item, probes));
  const siblingCalibration = siblings.map((item) => calibrate(item, probes));
  if (
    [...genuineCalibration, ...siblingCalibration].some(
      (item) => item.scores.length < PROBE_SCREEN.minimumCalibration,
    )
  )
    return inconclusive(0, probes);
  const answers: string[] = [];
  for (const index of probes) {
    let text: string;
    try {
      text = await seller.ask(
        PUBLISHED_PROBES[index]!,
        PROBE_SCREEN.maxTokens,
        true,
      );
    } catch (error) {
      const { phase, code } = sellerFailure(answers.length + 1, error);
      return { ...inconclusive(answers.length + 1, probes), phase, code };
    }
    const answer = category(text);
    if (!answer || outputTokens(text) > PROBE_SCREEN.maxTokens)
      return inconclusive(answers.length + 1, probes);
    answers.push(answer);
  }
  return classify(genuineCalibration, siblingCalibration, probes, answers);
}

function classify(
  genuineCalibration: ReturnType<typeof calibrate>[],
  siblingCalibration: ReturnType<typeof calibrate>[],
  probes: number[],
  answers: string[],
) {
  const genuineP = Math.max(
    ...genuineCalibration.map((item) => tail(item, probes, answers)),
  );
  const siblingP = Math.max(
    ...siblingCalibration.map((item) => tail(item, probes, answers)),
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
