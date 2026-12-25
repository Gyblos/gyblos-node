// Names, limits and shapes shared by the agent configuration generators and the host commands.
import { FREE_EXECUTION, REASONING_LEVELS } from '@gyblos/protocol/constants';

export const AGENT_TOOLS = {
  OPENCODE: 'opencode',
  PI: 'pi',
  CODEX: 'codex',
  CLAUDE_CODE: 'claude',
} as const;
export type AgentTool = (typeof AGENT_TOOLS)[keyof typeof AGENT_TOOLS];

const { LOW, MEDIUM, HIGH } = REASONING_LEVELS;
export const OPENCODE_VARIANTS = Object.fromEntries(
  [LOW, MEDIUM, HIGH].map((level) => [level, { reasoningEffort: level }]),
);

const CODEX_INPUT_SHARE = 0.625;
const BYTES_PER_TOKEN = 4;
export const AGENT_SETUP = {
  provider: 'gyblos',
  name: 'Gyblos',
  // What a free endpoint accepts as a key: anything, but some clients refuse an empty one.
  freeKey: 'gyblos-local',
  // Conservative configuration fallback, not a verified capacity claim for an unknown seller.
  contextTokens: 8192,
  claudeContextTokens: 16_384,
  maxContextTokens: 10_000_000,
  codexCompactTokens: Math.floor(
    (FREE_EXECUTION.inputBytes * CODEX_INPUT_SHARE) / BYTES_PER_TOKEN,
  ),
  maxModels: 32,
  namePattern: /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/,
  envPattern: /^[A-Z_][A-Z0-9_]{0,63}$/,
  keyPathPattern:
    /^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f\x7f-\x9f\u2018-\u201b\u2028\u2029"'`$%!{}]{1,1023}$/,
  // Where each tool reads its configuration, relative to its own directory (see agentFilePath).
  files: {
    opencode: 'opencode.json',
    pi: 'models.json',
    codex: 'config.toml',
  },
  codexProfileSuffix: '.config.toml',
  writeLock: '.gyblos-config-write.lock',
  backupSuffix: '.before-gyblos',
  renameAttempts: 5,
  renameRetryMs: 50,
  renameRetryCodes: ['EACCES', 'EBUSY', 'EPERM'],
} as const;

export interface AgentModel {
  id: string;
  maxOutputTokens: number;
  contextTokens?: number;
}
export interface AgentEndpoint {
  // The buyer's origin, e.g. http://127.0.0.1:4031.
  origin: string;
  models: readonly AgentModel[];
  // A paid endpoint's bearer token, by environment variable name; absent for a free endpoint.
  tokenEnv?: string;
  keyFile?: AgentKeyFile;
}
export interface AgentKeyFile {
  path: string;
  powershell?: string;
}

export const CODEX_MARKS = {
  start: '# >>> gyblos (managed by Gyblos)',
  end: '# <<< gyblos',
  profile: '# gyblos profile (managed by Gyblos)',
  profileDigest: '# gyblos profile sha256: ',
} as const;

export const CODEX_PROFILE_FIELDS: readonly string[] = [
  'model_provider',
  'model',
  'web_search',
  'model_context_window',
  'model_auto_compact_token_limit',
];
export const CODEX_LEGACY_MARKS = {
  start: '# >>> gyblos (managed by pnpm buyer:agent codex)',
  profile: '# gyblos profile (managed by pnpm buyer:agent codex)',
} as const;

// Canonical configuration-generator error codes, shared with the host commands.
export const AGENT_SETUP_CODES = {
  ENDPOINT: 'ENDPOINT',
  FILE: 'FILE',
} as const;

export const AGENT_SETUP_DIAGNOSTICS = {
  component: 'agent-setup',
  operation: 'write',
  phases: { BACKUP: 'backup', TEMPORARY: 'temporary', LOCK: 'lock' },
  codes: { CLEANUP_FAILED: 'AGENT_SETUP_CLEANUP_FAILED' },
} as const;
