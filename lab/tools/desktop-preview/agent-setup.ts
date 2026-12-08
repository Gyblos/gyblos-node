import { USDC_AGENT_SETUP } from '@gyblos/desktop/usdc-api-model';
import {
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';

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
