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

export const SCENARIO_COMMANDS = {
  LIST: 'list',
} as const;

export const SCENARIO_OPTIONS = {
  JSONL: 'jsonl',
  FIND: 'find',
} as const;
