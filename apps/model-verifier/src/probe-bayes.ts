import { createHash } from 'node:crypto';

import { PROBE_BAYES } from './constants';
import prior from './modelun-prior.json' with { type: 'json' };
import type { Enrolled } from './probe-selection';

interface Scene {
  attempts: number;
  valid: number;
  counts: Readonly<Record<string, number | undefined>>;
}

const bank: readonly Scene[][][] = prior;
const sum = (values: number[]) =>
  values.reduce((total, value) => total + value, 0);

function priorComponents(index: number, words: string[]) {
  const keys = words.map((word) =>
    createHash('sha256').update(word).digest('hex'),
  );
  return bank[index]!.map((scenes) => {
    const component = Array<number>(words.length + 1).fill(0);
    for (const scene of scenes) {
      const counts = keys.map((key) => scene.counts[key] ?? 0);
      counts.push(scene.valid - sum(counts));
      const total =
        scene.attempts + PROBE_BAYES.halfCount * (counts.length + 1);
      counts.forEach((count, i) => {
        component[i] =
          component[i]! +
          (count + PROBE_BAYES.halfCount) / total / scenes.length;
      });
    }
    return component;
  });
}

function posterior(counts: number[], components: number[][]) {
  const strength = PROBE_BAYES.strength;
  const weights = components.map((component) => {
    let weight = 1;
    for (const [i, count] of counts.entries()) {
      for (let j = 0; j < count; j++) weight *= strength * component[i]! + j;
    }
    return weight;
  });
  const totalWeight = sum(weights);
  const masses = counts.map(
    (count, i) =>
      count +
      (strength *
        sum(components.map((component, j) => weights[j]! * component[i]!))) /
        totalWeight,
  );
  const total = sum(masses);
  return masses.map((x) => x / total);
}

export function empiricalBayesRatio(
  target: Enrolled[],
  siblings: Enrolled[],
  probes: number[],
) {
  const refs = [...target, ...siblings];
  const questions = probes.map((question) => {
    const words = [
      ...new Set(
        refs.flatMap((ref) => [...(ref.counts[question]?.counts.keys() ?? [])]),
      ),
    ].sort();
    const components = priorComponents(question, words);
    const probabilities = refs.map((ref) =>
      posterior(
        [
          ...words.map((word) => ref.counts[question]?.counts.get(word) ?? 0),
          0,
        ],
        components,
      ),
    );
    return { index: new Map(words.map((word, i) => [word, i])), probabilities };
  });
  return (answers: readonly string[]) => {
    const likelihoods = refs.map((_, reference) =>
      questions.reduce(
        (value, question, i) =>
          value *
          question.probabilities[reference]![
            question.index.get(answers[i]!) ?? question.index.size
          ]!,
        1,
      ),
    );
    return (
      Math.log(sum(likelihoods.slice(0, target.length)) / target.length) -
      Math.log(sum(likelihoods.slice(target.length)) / siblings.length)
    );
  };
}
