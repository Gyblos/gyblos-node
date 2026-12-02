// Validates untrusted JSONL/child output and copies only bounded, content-free metadata.
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
  GATEWAY_DIAGNOSTIC_FORMAT as gateway,
} from './constants';
import type { DiagnosticRecord } from './diagnostics';

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/;
function catalogValue<T extends string>(
  catalog: Record<string, T>,
  value: unknown,
) {
  return Object.values(catalog).find((entry) => entry === value);
}
function token(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= DIAGNOSTIC_FORMAT.tokenCharacters &&
    TOKEN.test(value)
  );
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function optionalInteger(value: unknown) {
  return value === undefined || integer(value);
}
function gatewayMetadata(component: unknown, field: (name: string) => unknown) {
  if (component !== gateway.component) return {};
  const statusClass = field('statusClass');
  const keyDigestPrefix = field('keyDigestPrefix');
  if (
    (statusClass !== undefined &&
      (!integer(statusClass) ||
        statusClass < 1 ||
        statusClass > gateway.maxStatusClass)) ||
    (keyDigestPrefix !== undefined &&
      (typeof keyDigestPrefix !== 'string' ||
        keyDigestPrefix.length !== gateway.prefixChars ||
        !/^[a-f0-9]+$/.test(keyDigestPrefix)))
  )
    return undefined;
  return {
    ...(statusClass === undefined ? {} : { statusClass }),
    ...(keyDigestPrefix === undefined ? {} : { keyDigestPrefix }),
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
    const level = catalogValue(DIAGNOSTIC_LEVELS, field('level'));
    const component = field('component');
    const operation = field('operation');
    const phase = field('phase');
    const correlationId = field('correlationId');
    const code = field('code');
    const outcome = catalogValue(DIAGNOSTIC_OUTCOMES, field('outcome'));
    const cause = catalogValue(DIAGNOSTIC_CAUSES, field('cause'));
    const durationMs = field('durationMs');
    const gatewayFields = gatewayMetadata(component, field);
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
      !gatewayFields ||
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
      durationMs:
        component === gateway.component
          ? Math.floor(durationMs / gateway.timingBucketMs) *
            gateway.timingBucketMs
          : durationMs,
      ...gatewayFields,
      ...(scenario === undefined ? {} : { scenario }),
      ...(exitCode === undefined ? {} : { exitCode }),
      // Validated OS signal metadata is not interpreted as a control instruction.
      ...(signal === undefined
        ? {}
        : { signal: signal as NodeJS.Signals | null }),
      ...(stdoutBytes === undefined ? {} : { stdoutBytes }),
      ...(stderrBytes === undefined ? {} : { stderrBytes }),
    };
  } catch {
    return undefined;
  }
}
