export const SCENARIO_TOOL = {
  version: 1,
  filePrefix: 'gyblos-scenario-',
  virtualStepMs: 1_000,
  findName: 'scenario',
  digestPrefix: 'sha256:',
  aliases: {
    id: 'id',
    time: '#time',
    uuid: '#uuid',
  },
} as const;

export const SCENARIO_COMMANDS = {
  LIST: 'list',
} as const;

export const SCENARIO_OPTIONS = {
  JSONL: 'jsonl',
  FIND: 'find',
} as const;
