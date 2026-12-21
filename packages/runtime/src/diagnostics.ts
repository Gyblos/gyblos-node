// Owner catalogs supply codes and phases; runtime owns only safe envelopes and lifecycle metadata.
import { AssertionError } from 'node:assert';
import { randomUUID } from 'node:crypto';

import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
  type DiagnosticCause,
  type DiagnosticLevel,
  type DiagnosticOutcome,
  type DiagnosticStepCode,
  type RequestTimingPhase,
  type RequestTimingRelay,
} from './constants';
import { diagnosticRecord } from './diagnostic-record';
import { PrivateFileError } from './private-file';

export { diagnosticRecord, parseDiagnosticTiming } from './diagnostic-record';
export { createDiagnosticLog } from './diagnostic-log';
export {
  readDiagnostics,
  followDiagnostics,
  type DiagnosticFilter,
} from './diagnostic-reader';
export interface DiagnosticTimingStep {
  phase: RequestTimingPhase;
  code: DiagnosticStepCode;
  durationMs: number;
  count?: number;
  index?: number;
}
export interface DiagnosticTiming {
  totalMs: number;
  firstTextMs?: number;
  transport?: string;
  relay?: RequestTimingRelay;
  steps: readonly DiagnosticTimingStep[];
}
export interface DiagnosticRecord {
  schema: typeof DIAGNOSTIC_FORMAT.schema;
  id: string;
  at: string;
  version: string;
  level: DiagnosticLevel;
  component: string;
  operation: string;
  phase: string;
  correlationId: string;
  code: string;
  outcome: DiagnosticOutcome;
  cause: DiagnosticCause;
  durationMs: number;
  scenario?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  stdoutBytes?: number;
  stderrBytes?: number;
  chainError?: string;
  instructionIndex?: number;
  programError?: number;
  timing?: DiagnosticTiming;
}
export type DiagnosticSink = (record: DiagnosticRecord) => void;
export interface DiagnosticEvent<P, C> {
  phase: P;
  code: C;
  level?: DiagnosticLevel;
  outcome?: DiagnosticOutcome;
  cause?: DiagnosticCause;
  scenario?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  stdoutBytes?: number;
  stderrBytes?: number;
  chainError?: string;
  instructionIndex?: number;
  programError?: number;
  timing?: DiagnosticTiming;
}
export function diagnosticCause(error: unknown): DiagnosticCause {
  try {
    if (error instanceof AssertionError) return DIAGNOSTIC_CAUSES.ASSERTION;
    if (error instanceof SyntaxError) return DIAGNOSTIC_CAUSES.SYNTAX;
    if (error instanceof PrivateFileError) return DIAGNOSTIC_CAUSES.UNAVAILABLE;
    if (error instanceof Error && error.name === 'AbortError')
      return DIAGNOSTIC_CAUSES.ABORT;
    if (error instanceof Error && error.name === 'TimeoutError')
      return DIAGNOSTIC_CAUSES.TIMEOUT;
  } catch {
    /* Unknown errors never become messages or stacks. */
  }
  return DIAGNOSTIC_CAUSES.UNKNOWN;
}

// The parent owns the elapsed time and timestamp of its child-terminal observation.
export function diagnosticTiming() {
  let started: number | undefined;
  try {
    started = performance.now();
  } catch {
    /* Missing timing is not an operation failure. */
  }
  return (): Pick<DiagnosticRecord, 'at' | 'durationMs'> | undefined => {
    try {
      if (started !== undefined)
        return {
          at: new Date().toISOString(),
          durationMs: Math.floor(performance.now() - started),
        };
    } catch {
      /* A faulty clock drops metadata only. */
    }
    return undefined;
  };
}

function diagnosticStart() {
  try {
    return { correlationId: randomUUID(), started: performance.now() };
  } catch {
    return undefined;
  }
}
function silentOperation<P, C>() {
  return { correlationId: undefined, report(_event: DiagnosticEvent<P, C>) {} };
}

function outsideCatalog(
  record: DiagnosticRecord,
  catalog: {
    phases: readonly string[];
    codes: readonly string[];
    scenarios?: readonly string[];
    chainErrors?: readonly string[];
  },
) {
  return (
    !catalog.phases.includes(record.phase) ||
    !catalog.codes.includes(record.code) ||
    (record.scenario !== undefined &&
      !catalog.scenarios?.includes(record.scenario)) ||
    (record.chainError !== undefined &&
      !catalog.chainErrors?.includes(record.chainError))
  );
}
export function createDiagnostics<
  const P extends string,
  const C extends string,
>(options: {
  component: string;
  operation: string;
  phases: readonly P[];
  codes: readonly C[];
  scenarios?: readonly string[];
  chainErrors?: readonly string[];
  version?: string;
  level?: DiagnosticLevel;
  enabled?: boolean;
  sink?: DiagnosticSink;
}) {
  let dropped = 0;
  const levels = Object.values(DIAGNOSTIC_LEVELS);
  return {
    health: () => ({ dropped }),
    start() {
      if (options.enabled === false || !options.sink)
        return silentOperation<P, C>();
      const metadata = diagnosticStart();
      if (!metadata) {
        dropped++;
        return silentOperation<P, C>();
      }
      const { correlationId, started } = metadata;
      return {
        correlationId,
        report(event: DiagnosticEvent<P, C>) {
          if (options.enabled === false || !options.sink) return;
          try {
            // Projection precedes serialization; descriptors avoid invoking getters or toJSON.
            const record = diagnosticRecord({
              ...Object.fromEntries(
                Object.entries(Object.getOwnPropertyDescriptors(event))
                  .filter(([, descriptor]) => 'value' in descriptor)
                  .map(([key, descriptor]) => [key, descriptor.value]),
              ),
              schema: DIAGNOSTIC_FORMAT.schema,
              id: randomUUID(),
              at: new Date().toISOString(),
              version: options.version ?? DIAGNOSTIC_FORMAT.sourceVersion,
              component: options.component,
              operation: options.operation,
              correlationId,
              durationMs: Math.floor(performance.now() - started),
              level:
                Object.getOwnPropertyDescriptor(event, 'level')?.value ??
                DIAGNOSTIC_LEVELS.ERROR,
              outcome:
                Object.getOwnPropertyDescriptor(event, 'outcome')?.value ??
                DIAGNOSTIC_OUTCOMES.FAILURE,
              cause:
                Object.getOwnPropertyDescriptor(event, 'cause')?.value ??
                DIAGNOSTIC_CAUSES.UNKNOWN,
            });
            if (!record || outsideCatalog(record, options)) {
              dropped++;
              return;
            }
            if (
              levels.indexOf(record.level) <
              levels.indexOf(options.level ?? DIAGNOSTIC_LEVELS.WARN)
            )
              return;
            options.sink(record);
          } catch {
            dropped++;
          }
        },
      };
    },
  };
}
