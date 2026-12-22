export const CLI_RESULT_VERSION = 1;

export const CLI_FAILURE_CODES = {
  USAGE: { code: 'CLI_USAGE', remediation: 'Run the command with --help.' },
  CONFIG_MISSING: {
    code: 'CLI_CONFIG_MISSING',
    remediation: 'Run `gyblos seller init` or `gyblos buyer init` first.',
  },
  CONFIG_INVALID: {
    code: 'CLI_CONFIG_INVALID',
    remediation: 'Correct the reported settings and run the command again.',
  },
  PRIVATE_FILE_UNREADABLE: {
    code: 'CLI_PRIVATE_FILE_UNREADABLE',
    remediation: 'Check that the home directory belongs to this account.',
  },
  ALREADY_RUNNING: {
    code: 'CLI_ALREADY_RUNNING',
    remediation: 'Stop the other process using this home.',
  },
  SERVICE_UNSUPPORTED: {
    code: 'CLI_SERVICE_UNSUPPORTED',
    remediation: 'Install the background service by hand on this platform.',
  },
  REMOTE_FAILED: {
    code: 'CLI_REMOTE_FAILED',
    remediation: 'Check the network and the configured endpoint.',
  },
  CREDENTIALS_REJECTED: {
    code: 'CLI_CREDENTIALS_REJECTED',
    remediation: 'Supply valid credentials for this provider.',
  },
  INTERRUPTED: {
    code: 'CLI_INTERRUPTED',
    remediation: 'The command was stopped with Ctrl-C. Run it again.',
  },
  UNEXPECTED: {
    code: 'CLI_UNEXPECTED',
    remediation: 'Report this with the command you ran; nothing changed.',
  },
} as const;
export type CliFailureCode =
  (typeof CLI_FAILURE_CODES)[keyof typeof CLI_FAILURE_CODES]['code'];
export interface CliFailureEntry {
  readonly code: CliFailureCode;
  readonly remediation: string;
}
