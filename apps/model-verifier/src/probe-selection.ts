import {
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
  PROBE_SCREEN,
} from './constants';
import { PUBLISHED_PROBES } from './probe-pool';
import type { ProbeProfile } from './probe-profile';

function training(profile: ProbeProfile) {
  return PUBLISHED_PROBES.map((_, index) => {
    const counts = new Map<string, number>();
    for (const row of profile.rounds.slice(0, PROBE_SCREEN.fitRounds)) {
      const answer = row[index];
      if (!answer) continue;
      counts.set(answer, (counts.get(answer) ?? 0) + 1);
    }
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    return total > 0 ? { counts, total } : null;
  });
}
export type Enrolled = {
  profile: ProbeProfile;
  counts: ReturnType<typeof training>;
};

type Distribution = NonNullable<Enrolled['counts'][number]>;

function divergence(left: Distribution, right: Distribution) {
  let result = 0;
  for (const answer of new Set([
    ...left.counts.keys(),
    ...right.counts.keys(),
  ])) {
    const p = (left.counts.get(answer) ?? 0) / left.total;
    const q = (right.counts.get(answer) ?? 0) / right.total;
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

export function checkIdentities(profiles: ProbeProfile[]) {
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
}

export function prepareProbes(
  profiles: ProbeProfile[],
  modelId: string,
  limit: number = PROBE_SCREEN.queries,
) {
  checkIdentities(profiles);
  const enrolled = profiles.map((profile) => ({
    profile,
    counts: training(profile),
  }));
  const target = enrolled.filter(({ profile }) => profile.modelId === modelId);
  const siblings = enrolled.filter(
    ({ profile }) => profile.modelId !== modelId,
  );
  const ranked = PUBLISHED_PROBES.map((_, index) => ({
    index,
    value: utility(index, target, siblings),
  }))
    .filter((item) => Number.isFinite(item.value) && item.value > 0)
    .sort(
      (left, right) => right.value - left.value || left.index - right.index,
    );
  const complete = ranked.filter(({ index }) =>
    enrolled.every(
      ({ counts }) => counts[index]?.total === PROBE_SCREEN.fitRounds,
    ),
  );
  if (complete.length >= PROBE_SCREEN.minimumQueries) {
    return {
      target,
      siblings,
      probes: complete.slice(0, limit).map((item) => item.index),
    };
  }
  const candidates = ranked.filter(({ index }) =>
    enrolled.every(
      ({ counts }) =>
        (counts[index]?.total ?? 0) >= PROBE_SCREEN.minimumFitAnswers,
    ),
  );
  const rows = profiles.map((p) => p.rounds.slice(0, PROBE_SCREEN.fitRounds));
  let probes: number[] = [];
  let best = 0;
  function visit(indices: number[], margin: number, next: number) {
    if (indices.length >= PROBE_SCREEN.minimumQueries) {
      const completion = Math.min(
        ...rows.map(
          (fit) =>
            fit.filter((row) => indices.every((i) => row[i] != null)).length /
            fit.length,
        ),
      );
      const score = margin * completion;
      if (
        score > best ||
        (score === best && score > 0 && indices.length < probes.length)
      ) {
        best = score;
        probes = indices;
      }
    }
    if (indices.length === limit) return;
    for (let i = next; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      visit([...indices, candidate.index], margin + candidate.value, i + 1);
    }
  }
  visit([], 0, 0);
  return { target, siblings, probes };
}
