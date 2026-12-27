// Validates untrusted JSONL/child output and copies only bounded, content-free metadata.
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_PHASES,
  REQUEST_TIMING_RELAYS,
} from './constants';
import type {
  DiagnosticRecord,
  DiagnosticTiming,
  DiagnosticTimingStep,
} from './diagnostics';

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/;
function token(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= DIAGNOSTIC_FORMAT.tokenCharacters &&
    TOKEN.test(value)
  );
}
function catalogValue<T extends string>(
  catalog: Readonly<Record<string, T>>,
  value: unknown,
): value is T {
  return Object.values(catalog).some((item) => item === value);
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function optionalInteger(
  value: unknown,
  max = Number.MAX_SAFE_INTEGER,
): value is number | undefined {
  return value === undefined || (integer(value) && value <= max);
}
export function parseDiagnosticTiming(
  value: unknown,
): DiagnosticTiming | undefined {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return undefined;
    const field = (name: string): unknown =>
      Object.getOwnPropertyDescriptor(value, name)?.value;
    const totalMs = field('totalMs');
    const firstTextMs = field('firstTextMs');
    const transport = field('transport');
    const relay = field('relay');
    const steps = field('steps');
    if (
      !integer(totalMs) ||
      (firstTextMs !== undefined && !integer(firstTextMs)) ||
      (transport !== undefined && !token(transport)) ||
      (relay !== undefined && !catalogValue(REQUEST_TIMING_RELAYS, relay)) ||
      !Array.isArray(steps) ||
      steps.length > DIAGNOSTIC_FORMAT.maxTimingSteps
    )
      return undefined;
    const copied: DiagnosticTimingStep[] = [];
    for (const item of steps) {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        return undefined;
      const step = (name: string): unknown =>
        Object.getOwnPropertyDescriptor(item, name)?.value;
      const phase = step('phase');
      const code = step('code');
      const durationMs = step('durationMs');
      const count = step('count');
      const index = step('index');
      if (
        !catalogValue(REQUEST_TIMING_PHASES, phase) ||
        !catalogValue(DIAGNOSTIC_STEP_CODES, code) ||
        !integer(durationMs) ||
        (count !== undefined && !integer(count)) ||
        (index !== undefined &&
          !(
            integer(index) &&
            index >= 1 &&
            index <= DIAGNOSTIC_FORMAT.maxTimingIndex
          ))
      )
        return undefined;
      copied.push({
        phase,
        code,
        durationMs,
        ...(typeof count === 'number' ? { count } : {}),
        ...(typeof index === 'number' ? { index } : {}),
      });
    }
    return {
      totalMs,
      ...(typeof firstTextMs === 'number' ? { firstTextMs } : {}),
      ...(typeof transport === 'string' ? { transport } : {}),
      ...(typeof relay === 'string' ? { relay } : {}),
      steps: copied,
    };
  } catch {
    return undefined;
  }
}
function optionalFields(field: (name: string) => unknown) {
  const chainError = field('chainError');
  const instructionIndex = field('instructionIndex');
  const programError = field('programError');
  if (
    (chainError !== undefined && !token(chainError)) ||
    !optionalInteger(instructionIndex, DIAGNOSTIC_FORMAT.maxInstructionIndex) ||
    !optionalInteger(programError, DIAGNOSTIC_FORMAT.maxProgramError)
  )
    throw new TypeError('invalid chain fields');
  const timing = parseDiagnosticTiming(field('timing'));
  return {
    ...(chainError === undefined ? {} : { chainError }),
    ...(instructionIndex === undefined ? {} : { instructionIndex }),
    ...(programError === undefined ? {} : { programError }),
    ...(timing === undefined ? {} : { timing }),
  };
}
export function diagnosticRecord(input: unknown): DiagnosticRecord | undefined {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const field = (name: string): unknown =>
      Object.getOwnPropertyDescriptor(input, name)?.value;
    const schema = field('schema');
    const id = field('id');
    const at = field('at');
    const version = field('version');
    const level = Object.values(DIAGNOSTIC_LEVELS).find(
      (item) => item === field('level'),
    );
    const component = field('component');
    const operation = field('operation');
    const phase = field('phase');
    const correlationId = field('correlationId');
    const code = field('code');
    const outcome = Object.values(DIAGNOSTIC_OUTCOMES).find(
      (item) => item === field('outcome'),
    );
    const cause = Object.values(DIAGNOSTIC_CAUSES).find(
      (item) => item === field('cause'),
    );
    const durationMs = field('durationMs');
    const scenario = field('scenario');
    const exitCode = field('exitCode');
    const signal = field('signal');
    const stdoutBytes = field('stdoutBytes');
    const stderrBytes = field('stderrBytes');
    if (
      schema !== DIAGNOSTIC_FORMAT.schema ||
      !uuid(id) ||
      typeof at !== 'string' ||
      new Date(at).toISOString() !== at ||
      !token(version) ||
      !level ||
      !token(component) ||
      !token(operation) ||
      !token(phase) ||
      !uuid(correlationId) ||
      !token(code) ||
      !outcome ||
      !cause ||
      !integer(durationMs) ||
      (scenario !== undefined && !token(scenario)) ||
      (exitCode !== undefined && exitCode !== null && !integer(exitCode)) ||
      (signal !== undefined &&
        signal !== null &&
        (typeof signal !== 'string' || !SIGNAL.test(signal))) ||
      !optionalInteger(stdoutBytes) ||
      !optionalInteger(stderrBytes)
    )
      return;
    return {
      schema,
      id,
      at,
      version,
      level,
      component,
      operation,
      phase,
      correlationId,
      code,
      outcome,
      cause,
      durationMs,
      ...(scenario === undefined ? {} : { scenario }),
      ...(exitCode === undefined ? {} : { exitCode }),
      // Validated OS signal metadata is not interpreted as a control instruction.
      ...(signal === undefined
        ? {}
        : { signal: signal as NodeJS.Signals | null }),
      ...(stdoutBytes === undefined ? {} : { stdoutBytes }),
      ...(stderrBytes === undefined ? {} : { stderrBytes }),
      ...optionalFields(field),
    };
  } catch {
    return undefined;
  }
}
