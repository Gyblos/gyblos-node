import { PROBE_SCREEN, PROBE_SIGNALS } from './constants';
import { PUBLISHED_PROBES } from './probe-pool';
import { category, type ProbeProfile } from './probe-profile';
import { prepareProbes, type Enrolled } from './probe-selection';
import { sellerFailure, type VerifiedSeller } from './verify';

export { parseProbePanel } from './probe-panel';
export { readProbeProfile } from './probe-input';
export { parseProbeProfile, probePoolDigest } from './probe-profile';

function conformity(
  counts: Enrolled['counts'],
  probes: number[],
  answers: readonly (string | null)[],
) {
  let score = 1;
  for (const [position, index] of probes.entries()) {
    const answer = answers[position];
    if (!answer) return -Infinity;
    score *= 1 + (counts[index]?.counts.get(answer) ?? 0);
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
  const { target, siblings, probes } = prepareProbes(profiles, modelId);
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
