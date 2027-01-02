import assert from 'node:assert/strict';
import test from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import {
  BASELINE_PATHS,
  BASELINE_SEGMENTS,
} from '../support/request-baseline/constants';
import {
  baselineOptions,
  runBaseline,
} from '../support/request-baseline/runner';

void test(
  'one baseline round proves a free, an opened and a reused path and times each on the client clock',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { options } = baselineOptions(['--rounds', '1', '--overhead', '2']);
    const result = await runBaseline(options);
    assert.deepEqual(result.problems, []);
    assert.deepEqual(
      result.paths.map(({ path, attempts, outcomes }) => [
        path,
        attempts,
        outcomes,
      ]),
      [
        [BASELINE_PATHS.FREE_FIRST, 1, { complete: 1 }],
        [BASELINE_PATHS.FREE_REPEAT, 2, { complete: 2 }],
        [BASELINE_PATHS.PAID_OPEN, 1, { complete: 1 }],
        [BASELINE_PATHS.PAID_REUSE, 2, { complete: 2 }],
      ],
    );
    for (const { segments } of result.paths)
      for (const { segment, ms } of segments)
        assert.ok(ms.p50 !== null && ms.p50 >= 0, segment);
    const wait = result.paths[0]!.segments.find(
      ({ segment }) => segment === BASELINE_SEGMENTS.ENGINE_WAIT,
    );
    assert.ok(wait!.ms.p50! >= options.engineFirstMs - 1);
    for (const { chainReads, transactions, channel } of result.preparation)
      assert.deepEqual([chainReads, transactions, channel], [0, 0, null]);
    assert.ok(result.terminal.firstTextMs.p50! > 0);
    assert.equal(result.overhead?.onMinusOffMs.n, 2);
    const text = JSON.stringify(result);
    for (const secret of ['synthetic question', 'http://', BASELINE_TEXT])
      assert.equal(text.includes(secret), false, secret);
  },
);

const BASELINE_TEXT = 'baseline-w0';
