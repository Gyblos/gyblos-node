// Renderer-safe agent configuration metadata: environment references and model names, never credentials.
import {
  AGENT_SETUP,
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';
import { keyObject } from '@gyblos/protocol/buyer-api-keys';

import { USDC_AGENT_SETUP } from './x402/constants';

export interface AgentSetupPreview {
  tool: AgentTool;
  path: string;
  keyFile: string;
  backup?: string;
  profiles?: string[];
  command?: string;
}
const OPTIONAL = ['backup', 'profiles', 'command'] as const;
const text = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && !!value && value.length <= limit;
export function parseAgentSetupPreview(input: unknown): AgentSetupPreview {
  const present = (field: string) =>
    input && typeof input === 'object' && Object.hasOwn(input, field);
  const row = keyObject(input, [
    'tool',
    'path',
    'keyFile',
    ...OPTIONAL.filter(present),
  ]);
  const tool = Object.values(AGENT_TOOLS).find((tool) => tool === row.tool);
  const limit = USDC_AGENT_SETUP.maxPathCharacters;
  const profiles = row.profiles;
  if (
    !tool ||
    !text(row.path, limit) ||
    !text(row.keyFile, limit) ||
    (row.backup !== undefined && !text(row.backup, limit)) ||
    (row.command !== undefined &&
      (tool !== AGENT_TOOLS.CLAUDE_CODE ||
        !text(
          row.command,
          limit + USDC_AGENT_SETUP.claudeCommand.length + 3,
        ))) ||
    (profiles !== undefined &&
      (!Array.isArray(profiles) ||
        profiles.length > AGENT_SETUP.maxModels + 1 ||
        !profiles.every((path): path is string => text(path, limit))))
  )
    throw new Error('Invalid agent configuration');
  return {
    tool,
    path: row.path,
    keyFile: row.keyFile,
    ...(row.backup !== undefined ? { backup: row.backup } : {}),
    ...(Array.isArray(profiles) ? { profiles } : {}),
    ...(row.command !== undefined ? { command: row.command } : {}),
  };
}
