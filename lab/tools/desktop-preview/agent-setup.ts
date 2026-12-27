import { USDC_AGENT_SETUP } from '@gyblos/desktop/usdc-api-model';
import {
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';
import { MODEL_IDS } from '@gyblos/protocol/constants';

export const previewAgentModel = MODEL_IDS.QWEN3_0_6B;

export function detectedAgents(installed: string | null) {
  const names = installed?.split(',') ?? [
    AGENT_TOOLS.OPENCODE,
    AGENT_TOOLS.CODEX,
  ];
  const supported: readonly string[] = Object.values(AGENT_TOOLS);
  return [...new Set(names)].filter((name): name is AgentTool =>
    supported.includes(name),
  );
}

export function previewAgentReply(model: string | null, fail: boolean) {
  return model === previewAgentModel && !fail ? '4' : null;
}

const PROFILE = '~/Library/Application Support/gyblos-desktop';
const CLAUDE_SETTINGS = `${PROFILE}/claude-code.json`;
const SETTINGS = {
  [AGENT_TOOLS.OPENCODE]: '~/.config/opencode/opencode.json',
  [AGENT_TOOLS.CODEX]: '~/.codex/config.toml',
  [AGENT_TOOLS.PI]: '~/.pi/agent/models.json',
  [AGENT_TOOLS.CLAUDE_CODE]: CLAUDE_SETTINGS,
};

export const previewAgentSetup = (tool: AgentTool, id: string) => ({
  tool,
  path: SETTINGS[tool],
  keyFile: `${PROFILE}/agent-keys/${tool}-${id}.key`,
  ...(tool === AGENT_TOOLS.CLAUDE_CODE
    ? { command: `${USDC_AGENT_SETUP.claudeCommand} "${CLAUDE_SETTINGS}"` }
    : {}),
});
