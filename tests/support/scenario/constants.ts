export const SCENARIO_TOOL = {
  version: 1,
  filePrefix: 'gyblos-scenario-',
  virtualStepMs: 1_000,
  digestPrefix: 'sha256:',
} as const;

export const SCENARIO_ALIASES = {
  id: 'id',
  uuid: '#uuid',
  epochMs: '#ms',
  epochSeconds: '#s',
} as const;

export const SCENARIO_CHAT_PROGRESS =
  /^Preparing payment, phase opening, \d+ s elapsed\. Your question is sent when the channel is ready, while the price quote is still valid\. If the price quote expires after the deposit, the same seller is asked for a new one; the question is not sent if its price rose\.$/;

export const SCENARIO_COMMANDS = {
  LIST: 'list',
} as const;

export const SCENARIO_OPTIONS = {
  JSONL: 'jsonl',
  FIND: 'find',
} as const;
