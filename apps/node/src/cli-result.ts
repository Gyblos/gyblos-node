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
export type CliFailureCode = CliFailureEntry['code'];

export interface CliSuccess {
  readonly ok: true;
  readonly version: number;
  readonly data: unknown;
}

export interface CliFailure {
  readonly ok: false;
  readonly version: number;
  readonly code: CliFailureCode;
  readonly message: string;
  readonly remediation: string;
  readonly detail?: unknown;
}

export type CliResult = CliSuccess | CliFailure;

const URL_MARK = '://';
const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s]*/gi;

export function redactText(value: string): string {
  return value.includes(URL_MARK)
    ? value.replace(URL_PATTERN, (found) => urlOrigin(found))
    : value;
}

function replacer(_key: string, value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  return value;
}

export function successDocument(data: unknown): CliSuccess {
  return { ok: true, version: CLI_RESULT_VERSION, data };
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

function render(document: CliResult): { text: string; rendered: boolean } {
  try {
    return {
      text: `${JSON.stringify(document, replacer, 2)}\n`,
      rendered: true,
    };
  } catch {
    return { text: '', rendered: false };
  }
}

export function writeResult(
  context: { stdout: (text: string) => void },
  result: CliResult,
  failureExit: number = EXIT.failure,
): number {
  const rendered = render(result);
  if (rendered.rendered) {
    context.stdout(rendered.text);
    return result.ok ? EXIT.ok : failureExit;
  }
  context.stdout(
    `${JSON.stringify(
      failureDocument(
        CLI_FAILURE_CODES.UNEXPECTED,
        'the result could not be rendered as JSON',
      ),
      null,
      2,
    )}\n`,
  );
  return failureExit;
}
