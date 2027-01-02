import { REQUEST_TIMING_PHASES } from '@gyblos/runtime/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import {
  ANSWER_OUTCOMES,
  BASELINE,
  BASELINE_LIFECYCLES,
  BASELINE_PATHS,
  BASELINE_SEGMENTS,
  type BaselineLifecycle,
  type BaselinePath,
  type BaselineSegment,
} from './constants';
import type { ObservedAnswer } from './observe';

export interface EngineMarks {
  tag: string;
  receivedMs: number;
  firstTextMs: number | null;
}

export interface ChannelEvidence {
  before: string | null;
  after: string | null;
  open: boolean;
  transactions: number;
}

export interface BaselineSample {
  round: number;
  path: BaselinePath;
  answer: ObservedAnswer;
  engine: readonly EngineMarks[];
  timing: DiagnosticTiming | null;
  channel: ChannelEvidence;
  chainReads: number;
  buyerReads: number;
  timedReads: number;
  sellerReads: number;
  settledMs: number | null;
}

export interface Spread {
  n: number;
  p50: number | null;
  p95: number | null;
  min: number | null;
  max: number | null;
}

const PATHS = Object.values(BASELINE_PATHS);
const SEGMENTS = Object.values(BASELINE_SEGMENTS);
const EXPECTED: Record<BaselinePath, BaselineLifecycle> = {
  [BASELINE_PATHS.FREE_FIRST]: BASELINE_LIFECYCLES.FREE,
  [BASELINE_PATHS.FREE_REPEAT]: BASELINE_LIFECYCLES.FREE,
  [BASELINE_PATHS.PAID_OPEN]: BASELINE_LIFECYCLES.OPENED,
  [BASELINE_PATHS.PAID_REUSE]: BASELINE_LIFECYCLES.REUSED,
};

const rounded = (value: number) => Number(value.toFixed(1));

export function between(from: number | null, to: number | null) {
  return from === null || to === null ? null : rounded(to - from);
}

export function median(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return null;
  return rounded(
    sorted.length % 2 === 1 ? upper : (sorted[middle - 1]! + upper) / 2,
  );
}

export function spread(values: readonly (number | null)[]): Spread {
  const known = values
    .filter((value) => value !== null)
    .sort((left, right) => left - right);
  return {
    n: known.length,
    p50: median(known),
    p95:
      known.length < BASELINE.tailSamples
        ? null
        : known[Math.ceil(0.95 * known.length) - 1]!,
    min: known[0] ?? null,
    max: known.at(-1) ?? null,
  };
}

export function lifecycleOf({
  answer,
  channel,
}: Pick<BaselineSample, 'answer' | 'channel'>): BaselineLifecycle {
  const { before, after, open, transactions } = channel;
  if (answer.approvedAtomic === null)
    return after === null && transactions === 0
      ? BASELINE_LIFECYCLES.FREE
      : BASELINE_LIFECYCLES.UNPROVEN;
  if (after === null || !open) return BASELINE_LIFECYCLES.UNPROVEN;
  if (before === null && transactions > 0) return BASELINE_LIFECYCLES.OPENED;
  return before === after && transactions === 0
    ? BASELINE_LIFECYCLES.REUSED
    : BASELINE_LIFECYCLES.UNPROVEN;
}

export function segmentsOf({
  answer,
  engine,
}: Pick<BaselineSample, 'answer' | 'engine'>): Record<
  BaselineSegment,
  number | null
> {
  const call = engine.length === 1 ? engine[0]! : null;
  const received = call?.receivedMs ?? null;
  const written = call?.firstTextMs ?? null;
  return {
    [BASELINE_SEGMENTS.BEFORE_ENGINE]: between(answer.sentMs, received),
    [BASELINE_SEGMENTS.ENGINE_WAIT]: between(received, written),
    [BASELINE_SEGMENTS.RETURN]: between(written, answer.firstTextMs),
    [BASELINE_SEGMENTS.STREAM]: between(answer.firstTextMs, answer.lastTextMs),
    [BASELINE_SEGMENTS.FINISH]: between(answer.lastTextMs, answer.endMs),
  };
}

const firstTextOf = ({ answer }: BaselineSample) =>
  between(answer.sentMs, answer.firstTextMs);

function phasesOf(samples: readonly BaselineSample[]) {
  const names = new Set(
    samples.flatMap((row) => row.timing?.steps.map((step) => step.phase) ?? []),
  );
  return [...names]
    .map((phase) => {
      const perRequest = samples.flatMap(({ timing }) => {
        const steps = timing?.steps.filter((step) => step.phase === phase);
        if (!steps?.length) return [];
        return [
          {
            ms: steps.reduce((sum, step) => sum + step.durationMs, 0),
            count: steps.reduce((sum, step) => sum + (step.count ?? 1), 0),
          },
        ];
      });
      return {
        phase,
        ms: spread(perRequest.map((row) => row.ms)),
        count: median(perRequest.map((row) => row.count)),
      };
    })
    .sort((left, right) => (right.ms.p50 ?? 0) - (left.ms.p50 ?? 0));
}

function excessOf(
  samples: readonly BaselineSample[],
  reference: readonly BaselineSample[],
  value: (sample: BaselineSample) => number | null,
) {
  return spread(
    samples.map((sample) => {
      const mine = value(sample);
      const free = median(
        reference
          .filter((row) => row.round === sample.round)
          .flatMap((row) => value(row) ?? []),
      );
      return mine === null || free === null ? null : rounded(mine - free);
    }),
  );
}

function pathReport(path: BaselinePath, all: readonly BaselineSample[]) {
  const attempts = all.filter((row) => row.path === path);
  const samples = attempts.filter(
    (row) => row.answer.outcome === ANSWER_OUTCOMES.COMPLETE,
  );
  const reference = all.filter(
    (row) =>
      row.path === BASELINE_PATHS.FREE_REPEAT &&
      row.answer.outcome === ANSWER_OUTCOMES.COMPLETE,
  );
  const outcomes: Partial<Record<string, number>> = {};
  for (const { answer } of attempts)
    outcomes[answer.outcome] = (outcomes[answer.outcome] ?? 0) + 1;
  return {
    path,
    attempts: attempts.length,
    outcomes,
    firstTextMs: spread(samples.map(firstTextOf)),
    totalMs: spread(
      samples.map(({ answer }) => between(answer.sentMs, answer.endMs)),
    ),
    settledMs: spread(
      samples.map(({ answer, settledMs }) => between(answer.endMs, settledMs)),
    ),
    clientMinusBuyerMs: spread(samples.map(observerGap)),
    overFreeMs: excessOf(samples, reference, firstTextOf),
    segments: SEGMENTS.map((segment) => ({
      segment,
      ms: spread(samples.map((row) => segmentsOf(row)[segment])),
      overFreeMs: excessOf(
        samples,
        reference,
        (row) => segmentsOf(row)[segment],
      ),
    })),
    phases: phasesOf(samples),
    chainReads: spread(samples.map((row) => row.chainReads)),
    timedReads: spread(samples.map((row) => row.timedReads)),
    transactions: spread(samples.map((row) => row.channel.transactions)),
    approvedAtomic: [
      ...new Set(samples.map((row) => row.answer.approvedAtomic ?? '0')),
    ],
  };
}

function observerGap(sample: BaselineSample) {
  const seen = firstTextOf(sample);
  const reported = sample.timing?.firstTextMs;
  return seen === null || reported === undefined
    ? null
    : rounded(seen - reported);
}

const rpcReads = ({ timing }: BaselineSample) =>
  timing?.steps
    .filter((step) => step.phase === REQUEST_TIMING_PHASES.RPC_READ)
    .reduce((sum, step) => sum + (step.count ?? 1), 0);

function sampleProblems(sample: BaselineSample, previousAtomic: bigint) {
  const { answer, engine, path } = sample;
  if (answer.outcome !== ANSWER_OUTCOMES.COMPLETE) return [answer.outcome];
  const problems: string[] = [];
  const lifecycle = lifecycleOf(sample);
  if (lifecycle !== EXPECTED[path]) problems.push(`lifecycle ${lifecycle}`);
  if (engine.length !== 1) problems.push(`${engine.length} engine calls`);
  if (sample.timing === null) problems.push('no buyer timing');
  else if (rpcReads(sample) !== sample.timedReads)
    problems.push(
      `buyer timing counts ${rpcReads(sample)} of ${sample.timedReads} chain reads`,
    );
  if (sample.chainReads !== sample.buyerReads + sample.sellerReads)
    problems.push(
      `${sample.chainReads} chain reads, ${sample.buyerReads + sample.sellerReads} owned`,
    );
  const gap = observerGap(sample);
  if (gap !== null && (gap < -1 || gap > BASELINE.clockToleranceMs))
    problems.push(`client and buyer first text differ by ${gap} ms`);
  const charged = BigInt(answer.approvedAtomic ?? '0');
  const total = BigInt(answer.cumulativeAtomic ?? '0');
  if (lifecycle !== BASELINE_LIFECYCLES.FREE) {
    if (charged <= 0n || total !== previousAtomic + charged)
      problems.push('channel total is not the sum of its charges');
    if (sample.settledMs === null) problems.push('charge never settled');
  }
  return problems;
}

export function baselineProblems(samples: readonly BaselineSample[]) {
  const totals = new Map<string, bigint>();
  return samples.flatMap((sample) => {
    const channel = sample.channel.after ?? '';
    const found = sampleProblems(sample, totals.get(channel) ?? 0n);
    totals.set(channel, BigInt(sample.answer.cumulativeAtomic ?? '0'));
    return found.map(
      (problem) => `round ${sample.round} ${sample.path}: ${problem}`,
    );
  });
}

export function baselineReport(samples: readonly BaselineSample[]) {
  return PATHS.map((path) => pathReport(path, samples));
}
export type BaselinePathReport = ReturnType<typeof pathReport>;

export function pairedOverhead(
  pairs: readonly { off: ObservedAnswer; on: ObservedAnswer }[],
) {
  const first = (answer: ObservedAnswer) =>
    answer.outcome === ANSWER_OUTCOMES.COMPLETE
      ? between(answer.sentMs, answer.firstTextMs)
      : null;
  return {
    problems: pairs.flatMap(({ off, on }, index) =>
      [off, on]
        .filter(({ outcome }) => outcome !== ANSWER_OUTCOMES.COMPLETE)
        .map(({ outcome }) => `overhead pair ${index + 1}: ${outcome}`),
    ),
    pairs: pairs.length,
    offMs: spread(pairs.map(({ off }) => first(off))),
    onMs: spread(pairs.map(({ on }) => first(on))),
    onMinusOffMs: spread(
      pairs.map(({ off, on }) => {
        const before = first(off);
        const after = first(on);
        return before === null || after === null
          ? null
          : rounded(after - before);
      }),
    ),
  };
}
