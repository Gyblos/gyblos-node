import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_HTTP_DIAGNOSTICS } from '@gyblos/buyer/constants';
import {
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnosticLog,
  createDiagnostics,
} from '@gyblos/runtime/diagnostics';

import {
  ANSWER_OUTCOMES,
  BASELINE,
  BASELINE_LIFECYCLES,
  BASELINE_PATHS,
  BASELINE_SEGMENTS,
} from '../support/request-baseline/constants';
import { recordedTimings } from '../support/request-baseline/measure';
import type { ObservedAnswer } from '../support/request-baseline/observe';
import {
  baselineProblems,
  baselineReport,
  lifecycleOf,
  pairedOverhead,
  segmentsOf,
  spread,
  type BaselineSample,
} from '../support/request-baseline/report';
import {
  baselineOptions,
  onlyStopped,
} from '../support/request-baseline/runner';
import { steady } from '../support/request-baseline/steady';
import { baselineTable } from '../support/request-baseline/table';

const SENT = 1_000;
const ENGINE = { tag: '[baseline-1]', receivedMs: 1_200, firstTextMs: 1_220 };

function answer(changes: Partial<ObservedAnswer> = {}): ObservedAnswer {
  return {
    outcome: ANSWER_OUTCOMES.COMPLETE,
    status: 200,
    sentMs: SENT,
    firstEventMs: 1_225,
    firstReasoningMs: null,
    firstToolMs: null,
    firstTextMs: 1_225,
    lastTextMs: 1_260,
    finishMs: 1_265,
    usageMs: 1_265,
    endMs: 1_270,
    characters: 10,
    inputTokens: 12,
    outputTokens: 8,
    execution: 'free',
    approvedAtomic: null,
    cumulativeAtomic: null,
    ...changes,
  };
}

function sample(changes: Partial<BaselineSample> = {}): BaselineSample {
  return {
    round: 1,
    path: BASELINE_PATHS.FREE_REPEAT,
    answer: answer(),
    engine: [ENGINE],
    timing: { totalMs: 268, firstTextMs: 223, steps: [] },
    channel: { before: null, after: null, open: false, transactions: 0 },
    chainReads: 0,
    buyerReads: 0,
    timedReads: 0,
    sellerReads: 0,
    settledMs: null,
    ...changes,
  };
}

const paid = (
  cumulativeAtomic: string,
  changes: Partial<BaselineSample> = {},
) =>
  sample({
    path: BASELINE_PATHS.PAID_REUSE,
    answer: answer({ approvedAtomic: '30', cumulativeAtomic }),
    channel: {
      before: 'channel-1',
      after: 'channel-1',
      open: true,
      transactions: 0,
    },
    settledMs: 1_275,
    ...changes,
  });
const opened = () =>
  paid('30', {
    path: BASELINE_PATHS.PAID_OPEN,
    channel: {
      before: null,
      after: 'channel-1',
      open: true,
      transactions: 1,
    },
  });
const pathOf = (
  samples: readonly BaselineSample[],
  path: BaselineSample['path'],
) => baselineReport(samples).find((report) => report.path === path)!;

void test('the critical path segments add up to the whole request, and a missing mark stays unknown', () => {
  const whole = segmentsOf(sample());
  assert.deepEqual(whole, {
    [BASELINE_SEGMENTS.BEFORE_ENGINE]: 200,
    [BASELINE_SEGMENTS.ENGINE_WAIT]: 20,
    [BASELINE_SEGMENTS.RETURN]: 5,
    [BASELINE_SEGMENTS.STREAM]: 35,
    [BASELINE_SEGMENTS.FINISH]: 10,
  });
  const unseen = segmentsOf(sample({ engine: [] }));
  assert.equal(unseen[BASELINE_SEGMENTS.BEFORE_ENGINE], null);
  assert.equal(unseen[BASELINE_SEGMENTS.STREAM], 35);
});

void test('a small sample has no p95, and an unknown value is not a zero', () => {
  assert.deepEqual(spread([4, null, 1, 2]), {
    n: 3,
    p50: 2,
    p95: null,
    min: 1,
    max: 4,
  });
  assert.equal(spread([null]).p50, null);
  const many = Array.from({ length: BASELINE.tailSamples }, (_, at) => at + 1);
  assert.equal(spread(many).p95, 95);
});

void test('a failed answer stays in the count and out of the times', () => {
  const late = answer({
    outcome: ANSWER_OUTCOMES.TIMED_OUT,
    firstTextMs: null,
    lastTextMs: null,
    endMs: 61_000,
  });
  const samples = [sample(), sample({ answer: late })];
  const report = pathOf(samples, BASELINE_PATHS.FREE_REPEAT);
  assert.equal(report.attempts, 2);
  assert.deepEqual(report.outcomes, { complete: 1, 'timed-out': 1 });
  assert.equal(report.firstTextMs.n, 1);
  assert.deepEqual(baselineProblems(samples), [
    'round 1 free-repeat: timed-out',
  ]);
});

void test('the excess over free compares answers of the same round', () => {
  const slowRound = { sentMs: 0, firstTextMs: 1_000 };
  const report = pathOf(
    [
      sample(),
      paid('30'),
      sample({ round: 2, answer: answer(slowRound) }),
      paid('60', {
        round: 2,
        answer: answer({ ...slowRound, firstTextMs: 1_040 }),
      }),
    ],
    BASELINE_PATHS.PAID_REUSE,
  );
  assert.deepEqual([report.overFreeMs.min, report.overFreeMs.max], [0, 40]);
});

void test('reuse needs the same open channel and no transaction; a second paid answer alone is not proof', () => {
  const { answer: reply, channel } = paid('30');
  const proof = (changes: Partial<typeof channel>) =>
    lifecycleOf({ answer: reply, channel: { ...channel, ...changes } });
  assert.equal(proof({}), BASELINE_LIFECYCLES.REUSED);
  assert.equal(
    proof({ before: null, transactions: 1 }),
    BASELINE_LIFECYCLES.OPENED,
  );
  for (const changes of [
    { before: 'channel-0' },
    { transactions: 1 },
    { open: false },
    { before: null },
  ])
    assert.equal(proof(changes), BASELINE_LIFECYCLES.UNPROVEN);
  assert.equal(
    lifecycleOf({ answer: answer(), channel: { ...channel } }),
    BASELINE_LIFECYCLES.UNPROVEN,
  );
});

void test('charges that do not add up, double engine calls and miscounted reads are problems', () => {
  assert.deepEqual(baselineProblems([opened(), paid('60'), paid('90')]), []);
  assert.deepEqual(baselineProblems([opened(), paid('90')]), [
    'round 1 paid-reuse: channel total is not the sum of its charges',
  ]);
  const broken = sample({
    engine: [ENGINE, ENGINE],
    timedReads: 1,
    chainReads: 2,
    buyerReads: 1,
    timing: { totalMs: 268, firstTextMs: 100, steps: [] },
  });
  assert.deepEqual(baselineProblems([broken]), [
    'round 1 free-repeat: 2 engine calls',
    'round 1 free-repeat: buyer timing counts 0 of 1 chain reads',
    'round 1 free-repeat: 2 chain reads, 1 owned',
    'round 1 free-repeat: client and buyer first text differ by 125 ms',
  ]);
});

void test('the overhead is the median of per-pair differences, and a failed half is unknown', () => {
  const at = (ms: number) => answer({ firstTextMs: SENT + ms });
  const result = pairedOverhead([
    { off: at(100), on: at(103) },
    { off: at(900), on: at(901) },
    { off: at(10), on: answer({ outcome: ANSWER_OUTCOMES.ERROR }) },
  ]);
  assert.equal(result.pairs, 3);
  assert.deepEqual([result.onMinusOffMs.n, result.onMinusOffMs.p50], [2, 2]);
});

void test('an overhead answer that did not finish is a problem, not only a smaller sample', () => {
  const refused = answer({ outcome: ANSWER_OUTCOMES.REFUSED });
  const result = pairedOverhead([
    { off: answer(), on: answer() },
    { off: refused, on: answer() },
  ]);
  assert.deepEqual(result.problems, ['overhead pair 2: refused']);
});

void test('every recorded timing is read, past the default number of records', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-base-'));
  const directory = join(root, 'diagnostics');
  const log = createDiagnosticLog(directory);
  try {
    const requests = DIAGNOSTIC_FORMAT.defaultRecords + 5;
    const diagnostics = createDiagnostics({
      ...BUYER_HTTP_DIAGNOSTICS,
      phases: Object.values(BUYER_HTTP_DIAGNOSTICS.phases),
      codes: Object.values(BUYER_HTTP_DIAGNOSTICS.codes),
      sink: log.write,
      level: DIAGNOSTIC_LEVELS.DEBUG,
    });
    for (let index = 0; index < requests; index++)
      diagnostics.start().report({
        level: DIAGNOSTIC_LEVELS.DEBUG,
        phase: BUYER_HTTP_DIAGNOSTICS.phases.RESPONSE,
        code: BUYER_HTTP_DIAGNOSTICS.codes.COMPLETE,
        outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
        timing: { totalMs: index, steps: [] },
      });
    await log.close();
    assert.equal((await recordedTimings(directory)).length, requests);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('counts are taken once two readings agree, so a read in flight is not split', async () => {
  const readings = [
    [0, 1],
    [1, 1],
    [1, 1],
    [9, 9],
  ];
  let at = 0;
  const read = async () => readings[at++];
  assert.deepEqual(await steady(read, 1, 1_000), [1, 1]);
  assert.equal(at, 3);
});

void test('a stop hides its own abort, never a failed cleanup', async () => {
  const stop = new AbortController();
  const wait = delay(60_000, undefined, { signal: stop.signal });
  stop.abort();
  const aborted = await wait.catch((error: unknown) => error);
  const failedClose = new assert.AssertionError({ message: 'left open' });
  assert.equal(onlyStopped(aborted, stop.signal), true);
  assert.equal(onlyStopped(stop.signal.reason, stop.signal), true);
  assert.equal(onlyStopped(failedClose, stop.signal), false);
  assert.equal(onlyStopped(aborted, new AbortController().signal), false);
});

void test('options outside their range are refused', () => {
  for (const args of [
    ['--overhead', ''],
    ['--rounds', '0'],
    ['--chain-read-ms', '99999999999'],
    ['--tokens', '100000'],
  ])
    assert.throws(() => baselineOptions(args), /Not a whole number/);
});

void test('the table names unknown values and shows every outcome', () => {
  const text = baselineTable(
    baselineReport([sample({ engine: [] }), opened()]),
  );
  assert.match(text, /\| free-repeat \| 1 complete \|/);
  assert.match(text, /\| free-repeat \| before-engine \| unknown \|/);
  assert.match(text, /\| free-first \| 0 \| unknown \|/);
});
