import { urlOrigin } from './cli-format';
import { EXIT } from './constants';

export const CLI_RESULT_VERSION = 1;

export const CLI_FAILURE_CODES = {
  USAGE: {
    code: 'CLI_USAGE',
    remediation: 'Run the command with --help to see the arguments it accepts.',
  },
  CONFIG_MISSING: {
    code: 'CLI_CONFIG_MISSING',
    remediation:
      'Create the configuration first: run `gyblos seller init` or `gyblos buyer init`.',
  },
  CONFIG_INVALID: {
    code: 'CLI_CONFIG_INVALID',
    remediation: 'Correct the reported settings and run the command again.',
  },
  PRIVATE_FILE_UNREADABLE: {
    code: 'CLI_PRIVATE_FILE_UNREADABLE',
    remediation:
      'Check that the home directory belongs to this account and is readable.',
  },
  ALREADY_RUNNING: {
    code: 'CLI_ALREADY_RUNNING',
    remediation:
      'Stop the other process using this home, then run the command again.',
  },
  SERVICE_UNSUPPORTED: {
    code: 'CLI_SERVICE_UNSUPPORTED',
    remediation: 'Install the background service by hand on this platform.',
  },
  REMOTE_FAILED: {
    code: 'CLI_REMOTE_FAILED',
    remediation:
      'Check the network and the configured endpoint, then run the command again.',
  },
  CREDENTIALS_REJECTED: {
    code: 'CLI_CREDENTIALS_REJECTED',
    remediation: 'Supply valid credentials for this provider.',
  },
  INTERRUPTED: {
    code: 'CLI_INTERRUPTED',
    remediation:
      'The command was stopped with Ctrl-C. Run it again to finish the work.',
  },
  UNEXPECTED: {
    code: 'CLI_UNEXPECTED',
    remediation:
      'Report this with the command you ran; no settings were changed.',
  },
} as const;
export type CliFailureEntry =
  (typeof CLI_FAILURE_CODES)[keyof typeof CLI_FAILURE_CODES];

export interface CliSuccess {
  readonly ok: true;
  readonly version: number;
  readonly data: unknown;
}

export interface CliFailure {
  readonly ok: false;
  readonly version: number;
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
  readonly detail?: unknown;
}

export type CliResult = CliSuccess | CliFailure;

const URL_MARK = '://';

function redactValue(value: unknown): unknown {
  if (typeof value === 'string')
    return value.includes(URL_MARK) ? urlOrigin(value) : value;
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    const redacted: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value))
      redacted[key] = redactValue(inner);
    return redacted;
  }
  return value;
}

export function successDocument(data: unknown): CliSuccess {
  return { ok: true, version: CLI_RESULT_VERSION, data: redactValue(data) };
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
  const redacted = redactValue(detail);
  return redacted === undefined ? document : { ...document, detail: redacted };
}

export function writeResult(
  context: { stdout: (text: string) => void },
  result: CliResult,
  failureExit: number = EXIT.failure,
): number {
  context.stdout(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? EXIT.ok : failureExit;
}
