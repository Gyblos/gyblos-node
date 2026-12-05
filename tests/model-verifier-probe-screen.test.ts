import assert from 'node:assert/strict';
import test from 'node:test';

import { PROBE_SCREEN } from '@gyblos/model-verifier/constants';
import {
  parseProbeProfile,
  probePoolDigest,
  screenProbes,
} from '@gyblos/model-verifier/probes';

const target = 'qwen3-0.6b';
const sibling = 'qwen3-1.7b';
const selection = { modelId: target, variant: null, quantization: 'Q4_K_M' };

function profile(
  modelId: string,
  digit: string,
  quantization: string,
  thinking = false,
) {
  return {
    poolDigest: probePoolDigest(),
    modelId,
    tag: modelId.replace('qwen3-', 'qwen3:'),
    digest: digit.repeat(64),
    quantization,
    thinking,
    temperature: 0.6,
    rounds: Array.from({ length: 24 }, () =>
      Array.from({ length: 12 }, (_, i): string =>
        i < 4 && digit === 'c' ? 'fox' : modelId === target ? 'cat' : 'fox',
      ),
    ),
  };
}
const run = (
  panels: ReturnType<typeof profile>[],
  answer: string,
  quantization: string | null = selection.quantization,
) =>
  screenProbes(
    panels.map(parseProbeProfile),
    { selection: { ...selection, quantization }, ask: async () => answer },
    () => 1,
  );

void test('a calibrated sibling screen excludes probes that drift with honest quantization or reasoning', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'b', 'q4_k_m'),
    profile(target, 'c', 'q8_0', true),
  ];
  const honest = await run(panels, 'CAT.');
  assert.equal(honest.signal, 'compatible');
  assert.equal(honest.queries, 4);
  assert.deepEqual(honest.probes, [4, 5, 6, 7]);
  assert.equal((await run(panels, 'fox')).signal, 'review');
  assert.equal((await run(panels, 'never-seen')).signal, 'inconclusive');
  assert.equal(
    (await run(panels, '<think>secret</think>cat')).signal,
    'inconclusive',
  );
});
void test('missing deployment coverage abstains before asking the seller', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'b', 'q4_k_m'),
  ];
  for (const quant of ['q8_0', null])
    assert.equal((await run(panels, 'fox', quant)).queries, 0);
  assert.equal((await run([panels[0]!], 'cat')).queries, 0);
});
void test('calibration ties and unavailable calibration answers protect a genuine deployment', async () => {
  const genuine = profile(target, 'a', 'q4_k_m');
  genuine.rounds[5]!.fill('fox');
  const panels = [genuine, profile(sibling, 'b', 'q4_k_m')];
  assert.equal((await run(panels, 'fox')).signal, 'inconclusive');
  const invalid = { ...genuine, rounds: genuine.rounds.slice(0, 5) };
  assert.throws(() => parseProbeProfile(invalid));
  assert.throws(() =>
    parseProbeProfile({ ...genuine, poolDigest: '00'.repeat(32) }),
  );
  assert.equal(PROBE_SCREEN.fitRounds, 5);
});

void test('screening requests complete answers and abstains on a truncated one-word prefix', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'b', 'q4_k_m'),
  ].map(parseProbeProfile);
  const result = await screenProbes(
    panels,
    {
      selection,
      ask: async (_prompt: string, _budget: number, completeOnly?: boolean) =>
        completeOnly ? '' : 'cat',
    },
    () => 1,
  );
  assert.equal(result.signal, 'inconclusive');
  assert.equal(result.queries, 1);
});

void test('three useful probes run with their own calibration when a fourth would measure deployment drift', async () => {
  const genuine = profile(target, 'a', 'q4_k_m');
  const substitute = profile(sibling, 'b', 'q4_k_m');
  for (const row of substitute.rounds) row.fill('cat', 3);
  const result = await run([genuine, substitute], 'fox');
  assert.equal(result.signal, 'review');
  assert.equal(result.queries, 3);
  assert.deepEqual(result.probes, [0, 1, 2]);
});

void test('unusable calibration rounds reduce coverage and abstain before any seller request', async () => {
  const genuine = parseProbeProfile(profile(target, 'a', 'q4_k_m'));
  const alternative = parseProbeProfile(profile(sibling, 'b', 'q4_k_m'));
  genuine.rounds[5]!.fill(null);
  const outcome = await screenProbes(
    [genuine, alternative],
    { selection, ask: async () => 'cat' },
    () => 1,
  );
  assert.equal(outcome.queries, 0);
  assert.equal(outcome.signal, 'inconclusive');
});

void test('the same weights cannot enroll as two different model IDs', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'a', 'q4_k_m'),
  ];
  await assert.rejects(run(panels, 'fox'), { code: 'INVALID_PROBE_PROFILE' });
});

void test('permuted categorical counts remain exact calibration ties at the review cutoff', async () => {
  const genuine = profile(target, 'a', 'q4_k_m');
  const other = profile(sibling, 'b', 'q4_k_m');
  for (const [index, row] of genuine.rounds.entries()) {
    row.fill('same');
    row.fill(index >= 3 && index < 5 ? 'birch' : 'oak', 0, 3);
  }
  genuine.rounds[5]!.splice(0, 3, 'birch', 'birch', 'oak');
  for (const [index, row] of other.rounds.entries()) {
    row.fill('same');
    row.fill(index < 5 ? 'fox' : 'unseen', 0, 3);
  }
  const observed = ['oak', 'birch', 'birch'];
  const result = await screenProbes(
    [genuine, other].map(parseProbeProfile),
    { selection, ask: async () => observed.shift()! },
    () => 1,
  );
  assert.deepEqual(result, {
    signal: 'inconclusive',
    queries: 3,
    probes: [0, 1, 2],
    genuineP: 0.1,
    siblingP: 1,
  });
});

void test('an occasional missing fit answer preserves usable conditional distributions', async () => {
  const genuine = parseProbeProfile(profile(target, 'a', 'q4_k_m'));
  const other = parseProbeProfile(profile(sibling, 'b', 'q4_k_m'));
  for (const row of other.rounds) row.fill('cat', 2);
  genuine.rounds[0]![0] = null;
  const result = await screenProbes(
    [genuine, other],
    { selection, ask: async () => 'fox' },
    () => 1,
  );
  assert.equal(result.signal, 'review');
  assert.deepEqual(result.probes, [0, 1]);
  for (const row of genuine.rounds.slice(0, 5)) row[1] = row[0] ? null : 'cat';
  assert.equal(
    (
      await screenProbes(
        [genuine, other],
        { selection, ask: async () => 'fox' },
        () => 1,
      )
    ).queries,
    0,
  );
});

void test('missingness alone cannot distinguish identical complete transcripts', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'b', 'q4_k_m'),
  ].map(parseProbeProfile);
  for (const panel of panels) {
    for (const [i, row] of panel.rounds.entries()) {
      row.fill('oak');
      if (i < 4) {
        row[i % 2] = null;
        row[1 - (i % 2)] = panel.modelId === target ? 'cat' : 'fox';
      }
    }
  }
  const result = await screenProbes(
    panels,
    { selection, ask: async () => 'oak' },
    () => 1,
  );
  assert.deepEqual(result.probes, [0, 1]);
  assert.equal(result.signal, 'inconclusive');
  for (const panel of panels) panel.rounds[4]![0] = null;
  const disjoint = await screenProbes(
    panels,
    { selection, ask: async () => 'oak' },
    () => 1,
  );
  assert.equal(disjoint.queries, 0);
});

void test('two fully observed discriminating questions retain priority over noisy partial alternatives', async () => {
  const panels = [
    profile(target, 'a', 'q4_k_m'),
    profile(sibling, 'b', 'q4_k_m'),
  ].map(parseProbeProfile);
  for (const panel of panels) {
    for (const [i, row] of panel.rounds.entries()) {
      row.fill('same', 4);
      if (i === 0) {
        row[2] = null;
        row[3] = null;
      }
    }
  }
  const result = await screenProbes(
    panels,
    { selection, ask: async () => 'fox' },
    () => 1,
  );
  assert.deepEqual(result.probes, [0, 1]);
});
