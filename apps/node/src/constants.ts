// Canonical values of the node application: the seller background service's names, locations, limits and
// error codes, `seller init`'s defaults and codes, and `seller status`'s windows, limits and results.
// Rendering lives in service.ts and the CLIs in cli-service.ts, cli-init.ts, cli-status.ts and cli-rpc.ts. The unit and
// agent directories are operating-system locations under the account's home, not product-home paths
// (config/src/home.ts).
// 130 is the shell's code for a run stopped with Ctrl-C.

export const EXIT = {
  ok: 0,
  failure: 1,
  interrupted: 130,
  buyerWalletShortfall: 3,
} as const;

export const SECONDS_PER_MINUTE = 60;
export const ID_PREFIX_CHARS = 8;

export const SERVICE_KINDS = {
  SYSTEMD_USER: 'systemd-user',
  LAUNCHD: 'launchd',
  SCHEDULED_TASK: 'scheduled-task',
} as const;
export type ServiceKind = (typeof SERVICE_KINDS)[keyof typeof SERVICE_KINDS];

export const SERVICE_COMMANDS = {
  INSTALL: 'install',
  UNINSTALL: 'uninstall',
  RESTART: 'restart',
} as const;
export type ServiceCommand =
  (typeof SERVICE_COMMANDS)[keyof typeof SERVICE_COMMANDS];

// `seller rpc`'s subcommands (cli-rpc.ts); with none it shows the RPC in use.
export const RPC_COMMANDS = { SET: 'set', RESET: 'reset' } as const;

export const BUYER_CHANNELS_COMMANDS = { CLOSE: 'close' } as const;
export const BUYER_CHANNEL_CLOSE_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'close',
  phase: 'cleanup',
  code: 'CHANNEL_CLOSE_BUYER_STOP_FAILED',
} as const;
export const BUYER_CHANNEL_CLOSE_DOCS =
  'https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel';

export const SELLER_PROMO = 'promo';
export const SELLER_STATUS = 'status';
export const SELLER_UPDATE = 'update';
export const SELLER_PROMO_COMMANDS = {
  MINT: 'mint',
  LIST: 'list',
} as const;
export const SELLER_COMMANDS = {
  INIT: 'init',
  STATUS: SELLER_STATUS,
  UPDATE: SELLER_UPDATE,
  REGISTER: 'register',
  RPC: 'rpc',
  VERIFY: 'verify',
  NAME: 'name',
  SERVICE: 'service',
  PROMO: SELLER_PROMO,
} as const;
export const VERIFY_COMMANDS = { GITHUB: 'github' } as const;
export const CLI_COMMANDS = {
  LOGS: 'logs',
  DOCTOR: 'doctor',
  CONFIG: 'config',
} as const;
export const CONFIG_COMMANDS = { VALIDATE: 'validate' } as const;
export const ARGUMENT_VALUES = { JSON: '--json', OFF: 'off' } as const;
export const CLI_JSON_FLAG = ARGUMENT_VALUES.JSON;
export const SELLER_PROMO_LIMITS = {
  MINT_ARGUMENTS: 3,
  BPS_PER_PERCENT: 100,
  JSON_FLAG: CLI_JSON_FLAG,
} as const;

// Owner read/write only for files the service creates (launchd's log, the daemon's state).
const SERVICE_UMASK = 0o077;

export const SERVICE = {
  unit: 'gyblos-seller.service',
  label: 'com.gyblos.seller',
  // How long restart waits for a stopped Windows task to end, and how often restart checks any stopped
  // service.
  taskStopWaitMs: 30_000,
  taskStopPollMs: 500,
  taskStateProbeMs: 5_000,
  taskStates: {
    running: 'Running',
    queued: 'Queued',
    ready: 'Ready',
    disabled: 'Disabled',
  },
  stopOutcomes: {
    confirmed: 'confirmed',
    legacySignaled: 'legacy-signaled',
    none: 'none',
  },
  // How long one launchctl status probe may take before it is cut off.
  agentProbeMs: 5_000,
  description: 'Gyblos seller',
  // Relative to the repository, which is also the working directory so `--import tsx` resolves; the
  // daemon is its `start` command.
  entry: 'apps/node/src/bin.ts',
  start: ['seller', 'start'],
  systemdUserDirectory: '.config/systemd/user',
  launchAgentsDirectory: 'Library/LaunchAgents',
  // The daemon withdraws its listing and writes its public sequence after the first SIGINT.
  stopTimeoutSeconds: 120,
  secondMs: 1000,
  // Extra time a macOS restart allows beyond that for launchd to tear the agent down.
  agentStopMarginSeconds: 15,
  restartSeconds: 10,
  // systemd gives up after this many failed starts within the interval instead of retrying forever.
  startLimitBurst: 5,
  startLimitIntervalSeconds: 600,
  defaultCpuQuota: '100%',
  systemPath: '/usr/local/bin:/usr/bin:/bin',
  // What the seller itself uses besides an engine's headroom: a few hundred MiB, rounded up.
  sellerBaselineBytes: 512 * 1024 * 1024,
  unitMode: 0o644,
  umask: SERVICE_UMASK,
  // systemd's UMask= spelling of the same value.
  umaskOctal: SERVICE_UMASK.toString(8).padStart(4, '0'),
  environmentMaxBytes: 64 * 1024,
  // Windows: a per-user scheduled task started at logon runs `service-run`, a supervisor that keeps the
  // daemon running and stops it gracefully when asked through its named pipe.
  taskName: 'Gyblos\\Seller',
  taskDirectory: 'AppData/Local/Gyblos',
  taskFile: 'seller-task.xml',
  taskScript: 'seller-service.cmd',
  run: 'service-run',
  pipePrefix: '\\\\.\\pipe\\gyblos-seller-',
  stopRequest: 'stop',
  stopResponse: 'stopped',
  controlRequestMaxBytes: 64,
  controlResponseMaxBytes: 64,
  controlIdleMs: 1_000,
  controlPendingConnections: 8,
  pipeConnectRetryMs: 2_000,
  pipeConnectRetryDelayMs: 25,
  logMode: 0o600,
  taskHashCharacters: 16,
  pipeSecretBytes: 16,
} as const;

// Names seller.env may not set: the unit and launch agent set these themselves, and systemd's
// EnvironmentFile and the agent's shell would let the file override them behind doctor's back.
// Shell variables follow: macOS's sh exits when a file sets a read-only one, and the others change how
// the agent's shell runs.
export const SERVICE_RESERVED_VARIABLES = [
  'GYBLOS_HOME',
  'GYBLOS_CONFIG',
  // How the seller was installed is the installer's and the launcher's to say, not seller.env's.
  'GYBLOS_CONTAINER',
  'GYBLOS_PACKAGED',
  'GYBLOS_LAUNCHER',
  'PATH',
  'HOME',
  'UID',
  'EUID',
  'PPID',
  'SHELLOPTS',
  'BASHOPTS',
  'IFS',
  'ENV',
  'CDPATH',
  'SHELL',
  'PWD',
  'OLDPWD',
  'OPTIND',
  'OPTARG',
  'POSIXLY_CORRECT',
  // Windows: where programs, PowerShell modules and the account's folders are found.
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'PSMODULEPATH',
] as const;
// Prefixes that change how the runtime or the agent's shell loads code.
export const SERVICE_RESERVED_PREFIXES = [
  'NODE_',
  'LD_',
  'DYLD_',
  'TSX_',
  'OPENSSL_',
  'BASH',
] as const;

export const SERVICE_ERRORS = {
  UNSAFE_PATH: 'SERVICE_UNSAFE_PATH',
  MEMORY_INVALID: 'SERVICE_MEMORY_INVALID',
  MEMORY_TOO_LOW: 'SERVICE_MEMORY_TOO_LOW',
  CPU_INVALID: 'SERVICE_CPU_INVALID',
  PLATFORM_UNSUPPORTED: 'SERVICE_PLATFORM_UNSUPPORTED',
  ROOT_REFUSED: 'SERVICE_ROOT_REFUSED',
  ENVIRONMENT_UNREADABLE: 'SERVICE_ENVIRONMENT_UNREADABLE',
  ENVIRONMENT_INVALID: 'SERVICE_ENVIRONMENT_INVALID',
  ENVIRONMENT_RESERVED: 'SERVICE_ENVIRONMENT_RESERVED',
  ALREADY_INSTALLED: 'SERVICE_ALREADY_INSTALLED',
  NOT_INSTALLED: 'SERVICE_NOT_INSTALLED',
  RESTART_INCOMPLETE: 'SERVICE_RESTART_INCOMPLETE',
  UNINSTALL_INCOMPLETE: 'SERVICE_UNINSTALL_INCOMPLETE',
  DOCTOR_NOT_READY: 'SERVICE_DOCTOR_NOT_READY',
  COMMAND_FAILED: 'SERVICE_COMMAND_FAILED',
  EPHEMERAL_INSTALL: 'SERVICE_EPHEMERAL_INSTALL',
  OUTDATED: 'SERVICE_OUTDATED',
} as const;
export type ServiceErrorCode =
  (typeof SERVICE_ERRORS)[keyof typeof SERVICE_ERRORS];

// `gyblos seller init`: the starting values it offers and its error codes.
export const INIT_DEFAULTS = {
  // The dedicated selling Ollama of docs/running-a-node.md, apart from the Ollama app's 11434.
  ollamaUrl: 'http://127.0.0.1:11435',
  ollamaModel: 'qwen3:0.6b',
  openaiUrl: 'https://api.openai.com/v1',
  anthropicUrl: 'https://api.anthropic.com',
  openaiKeyEnv: 'OPENAI_API_KEY',
  anthropicKeyEnv: 'ANTHROPIC_API_KEY',
  dailyTokenCap: '200000',
  perBuyerCap: '50000',
} as const;
// Owner only: an engine URL may carry a provider key in its path.
export const INIT_FILE_MODE = 0o600;

export const INIT_ERRORS = {
  MISSING_VALUE: 'INIT_MISSING_VALUE',
  INVALID_ENGINE: 'INIT_INVALID_ENGINE',
  INVALID_NUMBER: 'INIT_INVALID_NUMBER',
  CONFIG_INVALID: 'INIT_CONFIG_INVALID',
  FILE_EXISTS: 'INIT_FILE_EXISTS',
  UNSAFE_PATH: 'INIT_UNSAFE_PATH',
  WRITE_FAILED: 'INIT_WRITE_FAILED',
  CANCELLED: 'INIT_CANCELLED',
} as const;
export type InitErrorCode = (typeof INIT_ERRORS)[keyof typeof INIT_ERRORS];

// `gyblos seller status`: its day window (the week is the receipts' own retention), its file and probe
// bounds and how far it pages the discovery index.
export const STATUS = {
  dayMs: 86_400_000,
  secondMs: 1000,
  maxOffers: 64,
  statusFileBytes: 64 * 1024,
  probeTimeoutMs: 5_000,
  probeOutputCharacters: 64 * 1024,
  indexPageSize: 200,
  maxIndexPages: 10,
  indexTimeoutMs: 10_000,
} as const;

export const SERVICE_STATES = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  NOT_INSTALLED: 'not installed',
  UNKNOWN: 'unknown',
} as const;
export type ServiceState = (typeof SERVICE_STATES)[keyof typeof SERVICE_STATES];

export const STATUS_RESULTS = {
  RUNNING: 'RUNNING',
  STARTING: 'STARTING',
  // The last start failed: status.json says failed, or a restart is under way after a failure.
  FAILING: 'FAILING',
  STOPPED: 'STOPPED',
  NOT_CONFIRMED: 'NOT_CONFIRMED',
} as const;
export type StatusResult = (typeof STATUS_RESULTS)[keyof typeof STATUS_RESULTS];

// Why `seller status` or `seller register` found no usable seller role in this home.
export const SELLER_ROLE_ERRORS = {
  MISSING: 'SELLER_ROLE_MISSING',
  UNREADABLE: 'SELLER_ROLE_UNREADABLE',
  NOT_SELLER: 'SELLER_ROLE_NOT_SELLER',
} as const;
export type SellerRoleErrorCode =
  (typeof SELLER_ROLE_ERRORS)[keyof typeof SELLER_ROLE_ERRORS];

export const REGISTER = {
  timeoutMs: 15_000,
  lamportsPerSol: 1_000_000_000n,
  solDecimals: 9,
  // What to wait for when the registration cannot be estimated without SOL: 0.02, which covers the
  // one-time 8004 registration (about 0.01 SOL) with margin.
  simulationFundingLamports: 20_000_000n,
  // How many times, on a terminal, registration waits for SOL and tries again before giving up.
  fundWaits: 3,
} as const;

export const REGISTER_ERRORS = {
  CONFIG_INVALID: 'REGISTER_CONFIG_INVALID',
  IDENTITY_UNAVAILABLE: 'REGISTER_IDENTITY_UNAVAILABLE',
  CANCELLED: 'REGISTER_CANCELLED',
  NETWORK_MISMATCH: 'REGISTER_NETWORK_MISMATCH',
} as const;
export type RegisterErrorCode =
  (typeof REGISTER_ERRORS)[keyof typeof REGISTER_ERRORS];

export const LOG_ROLES = {
  BUYER: 'buyer',
  SELLER: 'seller',
  LAB: 'lab',
} as const;

// `gyblos seller verify github` (cli-verify-github.ts): its steps, bounds and codes.
export const VERIFY_GITHUB = {
  gistWebOrigin: 'https://gist.github.com',
  gistRawOrigin: 'https://gist.githubusercontent.com',
  // The gist's description, followed by the NodeId, so a gist made before an interruption is found again.
  gistDescription: 'Gyblos node verification',
  // Public gists of the signed-in account that `gh gist list` reads when looking for that gist.
  ghListLimit: 100,
  indexTimeoutMs: 15_000,
  gistTimeoutMs: 5_000,
  ghTimeoutMs: 30_000,
  ghOutputCharacters: 64 * 1024,
  stateVersion: 1,
  stateBytes: 4_096,
  // A CHECK_DEFERRED wait this short is waited out once; a longer one is left to a later run.
  maxWaitSeconds: 120,
  msPerSecond: 1000,
} as const;
// What a local verification has done so far; every run checks the index and the gist again first.
export const VERIFY_STEPS = {
  // A gist is chosen and not verified yet.
  GIST: 'gist',
  VERIFIED: 'verified',
  // The saved gist was not found on GitHub: neither it nor the index's copy of it is used again.
  GIST_MISSING: 'gist-missing',
} as const;
export type VerifyStep = (typeof VERIFY_STEPS)[keyof typeof VERIFY_STEPS];
// Where the gist a run uses came from.
export const GIST_SOURCES = {
  GIVEN: 'given',
  SAVED: 'saved',
  INDEX: 'index',
  CREATED: 'created',
} as const;
export type GistSource = (typeof GIST_SOURCES)[keyof typeof GIST_SOURCES];
// What reading a gist's raw text found.
export const GIST_CHECKS = {
  FOUND: 'found',
  MISSING: 'missing',
  NOT_FOUND: 'not-found',
  // The gist exists for the account but has no file named IDENTITY_CLAIM.proofFile.
  WRONG_FILE: 'wrong-file',
  // Any other answer (403, 5xx, a timeout): the index is asked anyway.
  UNKNOWN: 'unknown',
} as const;
export type GistCheck = (typeof GIST_CHECKS)[keyof typeof GIST_CHECKS];
export const VERIFY_ERRORS = {
  ACCOUNT_INVALID: 'VERIFY_ACCOUNT_INVALID',
  GIST_INVALID: 'VERIFY_GIST_INVALID',
  GIST_OWNER: 'VERIFY_GIST_OWNER_MISMATCH',
  NO_GIST: 'VERIFY_NO_GIST',
  PROOF_MISSING: 'VERIFY_PROOF_MISSING',
  PROOF_FILE_MISSING: 'VERIFY_PROOF_FILE_MISSING',
  GIST_NOT_FOUND: 'VERIFY_GIST_NOT_FOUND',
  CONFIG_INVALID: 'VERIFY_CONFIG_INVALID',
  STATE_FAILED: 'VERIFY_STATE_FAILED',
  SIGNING_FAILED: 'VERIFY_SIGNING_FAILED',
  GH_FAILED: 'VERIFY_GH_FAILED',
  NOT_VERIFIED: 'VERIFY_NOT_VERIFIED',
} as const;

export const NAME_ERRORS = {
  INVALID: 'NAME_INVALID',
  RESERVED: 'NAME_RESERVED',
  CONFIG_INVALID: 'NAME_CONFIG_INVALID',
  SIGNING_FAILED: 'NAME_SIGNING_FAILED',
} as const;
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
export type CliFailureEntry =
  (typeof CLI_FAILURE_CODES)[keyof typeof CLI_FAILURE_CODES];
export type CliFailureCode = CliFailureEntry['code'];

export const SELLER_NAME = {
  indexTimeoutMs: 15_000,
  showDelaySeconds: 10,
  clockNoteSeconds: 2,
  aheadNoteSeconds: 3,
  secondsShownUpTo: 120,
  minutesShownUpTo: 120,
  secondsPerMinute: SECONDS_PER_MINUTE,
  msPerSecond: 1000,
  garbled: /[?\ufffd]/,
  quoteMarks: /[\u2018\u201b\u2032`\u00b4]/,
} as const;
