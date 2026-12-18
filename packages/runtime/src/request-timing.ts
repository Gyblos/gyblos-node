import { AsyncLocalStorage } from 'node:async_hooks';

import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_OUTCOMES,
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_MARKS,
  REQUEST_TIMING_PHASES,
  type DiagnosticCause,
  type DiagnosticOutcome,
} from './constants';
import {
  diagnosticCause,
  type DiagnosticTiming,
  type DiagnosticTimingStep,
} from './diagnostics';

export interface RequestTimer {
  now(): number;
  mark(name: string): void;
  step(
    phase: string,
    code: string,
    durationMs: number,
    options?: { index?: number },
  ): void;
  tally(phase: string, durationMs: number): void;
  route(transport: string, relay?: string): void;
  seal(code: string): DiagnosticTiming;
}

const { START, WINNER, DISPATCH, FIRST_BYTE, LAST_BYTE } = REQUEST_TIMING_MARKS;
const ATTEMPT_MARKS = [DISPATCH, FIRST_BYTE, LAST_BYTE] as const;
const DERIVED = [
  [REQUEST_TIMING_PHASES.DISPATCH, WINNER, DISPATCH],
  [REQUEST_TIMING_PHASES.FIRST_BYTE, DISPATCH, FIRST_BYTE],
  [REQUEST_TIMING_PHASES.GENERATION, FIRST_BYTE, LAST_BYTE],
] as const;

const elapsed = (from: number, to: number) =>
  Math.max(0, Math.floor(to - from));

function derivedSteps(
  marks: ReadonlyMap<string, number>,
  code: string,
  end: number,
  closeFrom: number,
): DiagnosticTimingStep[] {
  const steps: DiagnosticTimingStep[] = [];
  for (const [phase, from, to] of DERIVED) {
    const begin = marks.get(from);
    const finish = marks.get(to);
    if (begin !== undefined && finish !== undefined)
      steps.push({
        phase,
        code: DIAGNOSTIC_STEP_CODES.OK,
        durationMs: elapsed(begin, finish),
      });
  }
  steps.push({
    phase: REQUEST_TIMING_PHASES.CLOSE,
    code,
    durationMs: elapsed(closeFrom, end),
  });
  return steps;
}

export function createRequestTimer(
  clock: () => number = () => performance.now(),
): RequestTimer {
  const started = clock();
  const marks = new Map<string, number>([[START, started]]);
  let latest: string = START;
  const steps: DiagnosticTimingStep[] = [];
  let route: { transport: string; relay?: string } | undefined;
  let sealed: DiagnosticTiming | undefined;
  return {
    now: clock,
    mark(name) {
      if (sealed !== undefined) return;
      if (name === WINNER)
        for (const stale of ATTEMPT_MARKS) marks.delete(stale);
      marks.set(name, clock());
      latest = name;
    },
    step(phase, code, durationMs, options) {
      if (sealed !== undefined) return;
      steps.push({
        phase,
        code,
        durationMs: Math.max(0, Math.floor(durationMs)),
        ...(options?.index === undefined ? {} : { index: options.index }),
      });
    },
    tally(phase, durationMs) {
      if (sealed !== undefined) return;
      const at = steps.findIndex(
        (step) => step.phase === phase && step.index === undefined,
      );
      const total = Math.max(0, Math.floor(durationMs));
      if (at < 0) {
        steps.push({
          phase,
          code: DIAGNOSTIC_STEP_CODES.OK,
          durationMs: total,
          count: 1,
        });
        return;
      }
      const current = steps[at]!;
      steps[at] = {
        ...current,
        durationMs: current.durationMs + total,
        count: (current.count ?? 1) + 1,
      };
    },
    route(transport, relay) {
      if (sealed !== undefined) return;
      route = relay === undefined ? { transport } : { transport, relay };
    },
    seal(code) {
      if (sealed !== undefined) return sealed;
      const end = clock();
      sealed = {
        totalMs: elapsed(started, end),
        ...(route ?? {}),
        steps: [
          ...steps,
          ...derivedSteps(marks, code, end, marks.get(latest) ?? started),
        ],
      };
      return sealed;
    },
  };
}

const ambient = new AsyncLocalStorage<RequestTimer>();

export function runWithRequestTimer<T>(
  timer: RequestTimer | undefined,
  run: () => T,
): T {
  return timer === undefined ? run() : ambient.run(timer, run);
}

export function currentRequestTimer(): RequestTimer | undefined {
  return ambient.getStore();
}

export function stepCodeFor(
  outcome: DiagnosticOutcome,
  cause: DiagnosticCause,
): string {
  if (outcome === DIAGNOSTIC_OUTCOMES.SUCCESS) return DIAGNOSTIC_STEP_CODES.OK;
  if (
    outcome === DIAGNOSTIC_OUTCOMES.TIMEOUT ||
    cause === DIAGNOSTIC_CAUSES.TIMEOUT
  )
    return DIAGNOSTIC_STEP_CODES.TIMEOUT;
  if (
    outcome === DIAGNOSTIC_OUTCOMES.CANCELLED ||
    cause === DIAGNOSTIC_CAUSES.ABORT
  )
    return DIAGNOSTIC_STEP_CODES.ABORTED;
  return DIAGNOSTIC_STEP_CODES.FAILED;
}

function stepCode(error: unknown): string {
  return stepCodeFor(DIAGNOSTIC_OUTCOMES.FAILURE, diagnosticCause(error));
}

export function timedStep<T>(
  step: { phase: string; index?: number; failed?: (value: T) => boolean },
  run: () => Promise<T>,
): Promise<T> {
  const timer = currentRequestTimer();
  return timer === undefined ? run() : timedRun(timer, step, run);
}

async function timedRun<T>(
  timer: RequestTimer,
  step: { phase: string; index?: number; failed?: (value: T) => boolean },
  run: () => Promise<T>,
): Promise<T> {
  const begin = timer.now();
  const options = step.index === undefined ? undefined : { index: step.index };
  try {
    const value = await run();
    timer.step(
      step.phase,
      step.failed?.(value)
        ? DIAGNOSTIC_STEP_CODES.FAILED
        : DIAGNOSTIC_STEP_CODES.OK,
      timer.now() - begin,
      options,
    );
    return value;
  } catch (error) {
    timer.step(step.phase, stepCode(error), timer.now() - begin, options);
    throw error;
  }
}
