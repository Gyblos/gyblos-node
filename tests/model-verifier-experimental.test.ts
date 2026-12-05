import assert from 'node:assert/strict';
import test from 'node:test';

import { main } from '@gyblos/model-verifier/main';
import * as probes from '@gyblos/model-verifier/probes';

const selection = {
  modelId: 'qwen3-0.6b',
  variant: null,
  quantization: 'Q4_K_M',
};
function reference(genuine: boolean) {
  const modelId = genuine ? selection.modelId : 'qwen3-1.7b';
  return probes.parseProbeProfile({
    poolDigest: probes.probePoolDigest(),
    modelId,
    tag: modelId.replace('-', ':'),
    digest: (genuine ? 'a' : 'b').repeat(64),
    quantization: 'q4_k_m',
    temperature: 0.6,
    thinking: false,
    rounds: Array.from({ length: 69 }, () =>
      Array.from({ length: 12 }, (_, q) =>
        q < 2 ? (genuine ? 'oak' : 'ash') : 'same',
      ),
    ),
  });
}
const seller = (ask: () => Promise<string>) => ({ selection, ask });

void test('the experimental Bayes ratio calibrates the same joint score in opposite tails on existing profiles', async () => {
  const panel = [reference(true), reference(false)];
  const one = ['alfa', 'alfa', 'alfa', 'alfa', 'bravo'];
  const two = ['bravo', 'bravo', 'bravo', 'charlie', 'charlie'];
  const three = ['alfa', 'bravo', 'bravo', 'charlie', 'charlie'];
  const four = ['alfa', 'alfa', 'alfa', 'bravo', 'bravo'];
  for (const [i, profile] of panel.entries()) {
    for (const [r, row] of profile.rounds.entries()) {
      row[0] = r < 5 ? (i === 0 ? one : three)[r]! : 'alfa';
      row[1] = r < 5 ? (i === 0 ? two : four)[r]! : i === 0 ? 'novel' : 'bravo';
    }
  }
  const source = seller(async () => 'alfa');
  assert.equal(
    (await probes.screenProbes(panel, source, () => 1)).signal,
    'inconclusive',
  );
  const result = await probes.screenProbes(
    panel,
    source,
    () => 1,
    'empirical-bayes',
  );
  assert.equal(result.signal, 'review');
  assert.ok('genuineP' in result && 'siblingP' in result);
  assert.equal(result.genuineP, 1 / 65);
  assert.equal(result.siblingP, 1);
  panel[0]!.rounds.slice(5).forEach((row) => row.fill(null));
  const sparse = await probes.screenProbes(
    panel,
    seller(async () => assert.fail()),
    () => 1,
    'empirical-bayes',
  );
  assert.equal(sparse.signal, 'inconclusive');
  assert.equal(sparse.queries, 0);
});

void test('mixture review waits for its fixed budget, uses disjoint control rounds and keeps missing evidence inconclusive', async () => {
  const panel = [reference(true), reference(false)];
  let calls = 0;
  const mixed = await probes.reviewMixture(
    panel,
    seller(async () => (++calls % 4 === 0 ? 'ash' : 'oak')),
    () => 1,
  );
  assert.equal(calls, 64);
  assert.equal(mixed.signal, 'review');
  assert.equal(mixed.queries, 64);
  assert.ok('fractionEstimate' in mixed && mixed.fractionEstimate !== null);
  assert.ok(Math.abs(mixed.fractionEstimate - 0.23438736414756037) < 1e-12);
  const honest = await probes.reviewMixture(
    panel,
    seller(async () => 'oak'),
    () => 1,
  );
  assert.equal(honest.signal, 'compatible');
  const missing = await probes.reviewMixture(
    panel,
    seller(async () => 'invalid\nanswer'),
    () => 1,
  );
  assert.equal(missing.signal, 'inconclusive');
  assert.equal(missing.queries, 64);
  panel[0]!.rounds.length = 36;
  const short = await probes.reviewMixture(
    panel,
    seller(async () => assert.fail()),
    () => 1,
  );
  assert.equal(short.signal, 'inconclusive');
  assert.equal(short.queries, 0);
});

void test('experimental options are rejected on signed commands and an invalid screening method is a usage error', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  for (const argv of [
    ['verify', '--method', 'empirical-bayes'],
    ['screen', '--method', 'typo'],
    ['mixture-review', '--method', 'empirical-bayes'],
  ]) {
    assert.equal(await main(argv), 1);
    assert.deepEqual(JSON.parse(errors.mock.calls.at(-1)!.arguments[0]), {
      ok: false,
      code: 'USAGE',
    });
  }
});

void test('a legitimate second deployment prevents a mixture review and ambiguous evidence abstains', async () => {
  const first = reference(true);
  const second = reference(true);
  second.digest = 'c'.repeat(64);
  second.quantization = 'q8_0';
  const sibling = reference(false);
  for (const row of second.rounds.slice(5)) row.fill('ash', 0, 2);
  const mixed = await probes.reviewMixture(
    [first, second, sibling],
    seller(async () => 'ash'),
    () => 1,
  );
  assert.equal(mixed.signal, 'inconclusive');
  assert.ok('fractionEstimate' in mixed && mixed.fractionEstimate === null);
  const failure = await probes.reviewMixture(
    [first, sibling],
    seller(async () => {
      throw Error('private seller text');
    }),
    () => 1,
  );
  assert.equal(failure.queries, 1);
  assert.equal(failure.signal, 'inconclusive');
  assert.ok(!JSON.stringify(failure).includes('private seller text'));
});

void test('both experimental tools accept the panel and dense-profile CLI paths before contacting sellers', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  for (const argv of [
    ['screen', '--method', 'empirical-bayes'],
    ['mixture-review'],
  ]) {
    for (const files of [
      ['--profile', 'absent-one', '--profile', 'absent-two'],
      ['--panel', 'absent-panel'],
    ]) {
      assert.equal(
        await main([
          ...argv,
          '--seller',
          'absent-seller',
          '--model',
          selection.modelId,
          ...files,
        ]),
        1,
      );
      assert.deepEqual(JSON.parse(errors.mock.calls.at(-1)!.arguments[0]), {
        ok: false,
        code: 'INVALID_PROBE_PROFILE',
      });
    }
  }
});
