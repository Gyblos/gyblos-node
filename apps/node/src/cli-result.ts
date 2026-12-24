import {
  CLI_FAILURE_CODES,
  CLI_RESULT_VERSION,
  type CliFailureCode,
  type CliFailureEntry,
} from './cli-constants';
import { URL_HIDDEN, urlOrigin } from './cli-format';
import { EXIT, PUBLIC_PAGES } from './constants';

export { CLI_FAILURE_CODES, CLI_RESULT_VERSION } from './cli-constants';
export type { CliFailureCode, CliFailureEntry } from './cli-constants';

export interface CliSuccess {
  readonly ok: true;
  readonly version: typeof CLI_RESULT_VERSION;
  readonly data: unknown;
}

export interface CliFailure {
  readonly ok: false;
  readonly version: typeof CLI_RESULT_VERSION;
  readonly code: CliFailureCode;
  readonly message: string;
  readonly remediation: string;
  readonly detail?: unknown;
}

export type CliResult = CliSuccess | CliFailure;

const URL_MARK = '://';
const URL_PATTERN = /[a-z][a-z0-9+.-]{0,63}:\/\/\S+/gi;
const URL_TAIL = /[.,;:!?)\]}"']+$/;
const RENDER_FAILED = 'the result could not be rendered as JSON';

function redactUrl(url: string): string {
  if (PUBLIC_PAGES.has(url)) return url;
  let scheme: string;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return URL_HIDDEN;
  }
  return scheme === 'http:' || scheme === 'https:'
    ? urlOrigin(url)
    : URL_HIDDEN;
}

export function redactText(value: string): string {
  if (!value.includes(URL_MARK)) return value;
  return value.replace(URL_PATTERN, (found) => {
    const tail = found.match(URL_TAIL)?.[0] ?? '';
    return `${redactUrl(found.slice(0, found.length - tail.length))}${tail}`;
  });
}

function uniqueKey(key: string, taken: Record<string, unknown>): string {
  if (!Object.hasOwn(taken, key)) return key;
  let suffix = 2;
  while (Object.hasOwn(taken, `${key} (${suffix})`)) suffix += 1;
  return `${key} (${suffix})`;
}

function harden(value: unknown, path: Set<object>): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (path.has(value)) throw new TypeError('cyclic document');
  path.add(value);
  try {
    const toJson: unknown = Reflect.get(value, 'toJSON');
    if (typeof toJson === 'function') {
      return harden(Reflect.apply(toJson, value, []), path);
    }
    if (Array.isArray(value)) return value.map((item) => harden(item, path));
    const redacted: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      redacted[uniqueKey(redactText(key), redacted)] = harden(item, path);
    }
    return redacted;
  } finally {
    path.delete(value);
  }
}

export function successDocument(data: unknown = null): CliSuccess {
  return { ok: true, version: CLI_RESULT_VERSION, data: data ?? null };
}

export function failureDocument(
  entry: CliFailureEntry,
  message: string,
  detail?: unknown,
): CliFailure {
  const document: CliFailure = {
    ok: false,
    version: CLI_RESULT_VERSION,
    code: entry.code,
    message,
    remediation: entry.remediation,
  };
  return detail === undefined ? document : { ...document, detail };
}

function serialize(document: CliResult, compact: boolean): string {
  return `${JSON.stringify(harden(document, new Set()), null, compact ? 0 : 2)}\n`;
}

function render(document: CliResult, compact: boolean): string | undefined {
  try {
    return serialize(document, compact);
  } catch {
    if (document.ok) return undefined;
    try {
      return serialize(
        {
          ok: false,
          version: document.version,
          code: document.code,
          message: document.message,
          remediation: document.remediation,
        },
        compact,
      );
    } catch {
      return undefined;
    }
  }
}

function write(
  context: { stdout: (text: string) => void },
  result: CliResult,
  failureExit: number,
  compact: boolean,
): number {
  const text = render(result, compact);
  if (text !== undefined) {
    context.stdout(text);
    return result.ok ? EXIT.ok : failureExit;
  }
  context.stdout(
    serialize(
      failureDocument(CLI_FAILURE_CODES.UNEXPECTED, RENDER_FAILED),
      compact,
    ),
  );
  return failureExit;
}

export function writeResult(
  context: { stdout: (text: string) => void },
  result: CliResult,
  failureExit: number = EXIT.failure,
): number {
  return write(context, result, failureExit, false);
}

export function writeResultLine(
  context: { stdout: (text: string) => void },
  result: CliResult,
  failureExit: number = EXIT.failure,
): number {
  return write(context, result, failureExit, true);
}
