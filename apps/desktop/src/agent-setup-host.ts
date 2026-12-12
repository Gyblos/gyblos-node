// Main-process agent actions reuse the buyer CLI's generators and atomic writer.
// The renderer chooses a tool, never a file path, arbitrary configuration text or a secret.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { desktopAgentPaths } from '@gyblos/config/home-desktop';
import {
  AGENT_SETUP,
  AGENT_TOOLS,
  type AgentEndpoint,
  type AgentTool,
} from '@gyblos/node/agent-setup';
import {
  writeAgentFile,
  writeClaudeCodeSettings,
} from '@gyblos/node/agent-setup-host';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { removeAgentKeys, writeAgentKey } from './agent-key-files';
import type { AgentSetupPreview } from './agent-setup-model';
import { USDC_AGENT_ERRORS, USDC_AGENT_SETUP } from './x402/constants';

export interface AgentSetupFiles {
  home: string;
  environment: Readonly<NodeJS.ProcessEnv>;
  profile: string;
  powershell?: string;
  sink?: DiagnosticSink;
}
export class AgentKeyError extends Error {
  constructor(
    readonly reason: Exclude<keyof typeof USDC_AGENT_ERRORS, 'FILE'>,
  ) {
    super(reason);
    this.name = 'AgentKeyError';
  }
}
export function desktopPowerShell(
  environment: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform = process.platform,
) {
  return platform === 'win32'
    ? join(
        environment.SystemRoot ?? 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      )
    : undefined;
}

export async function connectAgent(
  tool: AgentTool,
  endpoint: AgentEndpoint,
  key: { id: string; secret: string },
  files: AgentSetupFiles,
): Promise<{ preview: AgentSetupPreview; previousRemoved: boolean }> {
  const paths = desktopAgentPaths(files.profile);
  const keyPath = paths.key(tool, key.id);
  if (
    !AGENT_SETUP.keyPathPattern.test(keyPath) ||
    !AGENT_SETUP.keyPathPattern.test(paths.claudeSettings)
  )
    throw new AgentKeyError('KEY_FILE');
  const keyed = {
    ...endpoint,
    keyFile: {
      path: keyPath,
      ...(files.powershell ? { powershell: files.powershell } : {}),
    },
  };
  const written = await writeAgentKey(
    files.profile,
    tool,
    key.id,
    key.secret,
  ).catch(() => {
    throw new AgentKeyError('KEY_FILE');
  });
  let preview: AgentSetupPreview;
  try {
    if (tool === AGENT_TOOLS.CLAUDE_CODE) {
      const path = await writeClaudeCodeSettings(
        keyed,
        paths.claudeSettings,
        files.sink,
      );
      preview = {
        tool,
        path,
        keyFile: keyPath,
        command: `${USDC_AGENT_SETUP.claudeCommand} "${path}"`,
      };
    } else {
      const result = await writeAgentFile(
        tool,
        keyed,
        files.home,
        files.environment,
        files.sink,
      );
      preview = {
        tool,
        path: result.path,
        keyFile: keyPath,
        ...(result.backup !== undefined ? { backup: result.backup } : {}),
        ...(result.profiles !== undefined ? { profiles: result.profiles } : {}),
      };
    }
  } catch (error) {
    if (!written.existed) await rm(keyPath, { force: true });
    throw error;
  }
  const previousRemoved = await removeAgentKeys(
    files.profile,
    (file) => file.tool === tool && file.path !== keyPath,
  ).catch(() => false);
  return { preview, previousRemoved };
}
