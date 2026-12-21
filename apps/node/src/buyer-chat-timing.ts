import { DIAGNOSTIC_STEP_CODES } from '@gyblos/runtime/constants';
import type {
  DiagnosticTiming,
  DiagnosticTimingStep,
} from '@gyblos/runtime/diagnostics';

export const TURN_TIMING_WAIT_MS = 2_000;

export interface TurnTiming {
  begin(): void;
  deliver(timing: DiagnosticTiming): void;
  next(): Promise<DiagnosticTiming | undefined>;
}

export function turnTimingFor(
  requested: boolean | undefined,
): TurnTiming | undefined {
  return requested ? createTurnTiming(TURN_TIMING_WAIT_MS) : undefined;
}

export function createTurnTiming(waitMs: number): TurnTiming {
  let open = true;
  let latest: DiagnosticTiming | undefined;
  let waiting: ((timing: DiagnosticTiming | undefined) => void) | undefined;
  return {
    begin() {
      open = true;
      latest = undefined;
    },
    deliver(timing) {
      if (!open) return;
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve(timing);
        return;
      }
      latest = timing;
    },
    next() {
      if (latest !== undefined) {
        const ready = latest;
        latest = undefined;
        open = false;
        return Promise.resolve(ready);
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting = undefined;
          open = false;
          resolve(undefined);
        }, waitMs);
        waiting = (timing) => {
          clearTimeout(timer);
          open = false;
          resolve(timing);
        };
      });
    },
  };
}

function stepText(step: DiagnosticTimingStep): string {
  const index = step.index === undefined ? '' : ` #${step.index}`;
  const count = step.count === undefined ? '' : ` (${step.count}×)`;
  const code = step.code === DIAGNOSTIC_STEP_CODES.OK ? '' : ` ${step.code}`;
  return `${step.phase}${index} ${step.durationMs} ms${count}${code}`;
}

export function timingSummary(timing: DiagnosticTiming): string {
  const route = [timing.transport, timing.relay].filter(Boolean).join(' ');
  const via = route === '' ? '' : ` via ${route}`;
  const firstText =
    timing.firstTextMs === undefined
      ? ''
      : `; first text ${timing.firstTextMs} ms`;
  const phases = timing.steps.map(stepText).join(', ');
  return `Timing: ${timing.totalMs} ms total${via}${firstText}${phases === '' ? '' : `; ${phases}`}.`;
}
