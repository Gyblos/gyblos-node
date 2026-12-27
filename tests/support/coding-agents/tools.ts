import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGENT_TOOLS,
  agentFilePath,
  profileNames,
  type AgentTool,
} from '@gyblos/node/agent-setup';

import pins from '../../../lab/tools/coding-agents/package.json' with { type: 'json' };
import { CLI_E2E_MODEL } from '../cli-e2e-setup';

const FOLDER = fileURLToPath(
  new URL('../../../lab/tools/coding-agents/', import.meta.url),
);
export const AGENT_KEY_ENV = 'GYBLOS_API_KEY';

export interface CodingAgent {
  readonly tool: AgentTool;
  readonly package: keyof typeof pins.dependencies;
  readonly bin: string;
  readonly writes: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly prepare?: (root: string) => Promise<void>;
  readonly args: (
    prompt: string,
    model?: string,
    port?: number,
  ) => readonly string[];
  readonly ownServer?: boolean;
}

const codexProfile = (id: string) =>
  profileNames([{ id, maxOutputTokens: 1 }])[0]!;

export const CODING_AGENTS: Readonly<Record<AgentTool, CodingAgent>> = {
  codex: {
    tool: AGENT_TOOLS.CODEX,
    package: '@openai/codex',
    bin: 'codex',
    writes: true,
    env: {},
    args: (prompt, model = CLI_E2E_MODEL) => [
      'exec',
      '--profile',
      codexProfile(model),
      '--skip-git-repo-check',
      '--dangerously-bypass-approvals-and-sandbox',
      '--disable',
      'plugins',
      ...[
        'check_for_update_on_startup=false',
        'analytics.enabled=false',
        'feedback.enabled=false',
        'otel.metrics_exporter="none"',
      ].flatMap((setting) => ['--config', setting]),
      prompt,
    ],
  },
  opencode: {
    tool: AGENT_TOOLS.OPENCODE,
    package: '@opencode/cli',
    bin: 'opencode',
    writes: true,
    env: { OPENCODE_DISABLE_MODELS_FETCH: 'true' },
    prepare: async (root) => {
      const file = agentFilePath(AGENT_TOOLS.OPENCODE, root);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ update: 'disable' }));
    },
    ownServer: true,
    args: (prompt, model = CLI_E2E_MODEL, port) => [
      'run',
      ...(port === undefined
        ? ['--standalone']
        : ['--server', `http://127.0.0.1:${port}`]),
      '--auto',
      '--model',
      `gyblos/${model}`,
      prompt,
    ],
  },
  claude: {
    tool: AGENT_TOOLS.CLAUDE_CODE,
    package: '@anthropic-ai/claude-code',
    bin: 'claude',
    writes: false,
    env: {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_AUTOUPDATER: '1',
    },
    args: (prompt) => ['--print', '--allowedTools', 'Bash', '--', prompt],
  },
  pi: {
    tool: AGENT_TOOLS.PI,
    package: '@earendil-works/pi-coding-agent',
    bin: 'pi',
    writes: true,
    env: { PI_OFFLINE: '1' },
    args: (prompt, model = CLI_E2E_MODEL) => [
      '--print',
      '--model',
      `gyblos/${model}`,
      prompt,
    ],
  },
};

export const agentBinary = ({ bin }: CodingAgent) =>
  join(FOLDER, 'node_modules/.bin', bin);

export function agentMissing(agent: CodingAgent): string | false {
  const wanted = pins.dependencies[agent.package];
  let found: unknown;
  try {
    found = JSON.parse(
      readFileSync(
        join(FOLDER, 'node_modules', agent.package, 'package.json'),
        'utf8',
      ),
    ).version;
  } catch {
    found = undefined;
  }
  return found === wanted
    ? false
    : `${agent.package} ${wanted} is not installed (found: ${String(found ?? 'nothing')}); run: pnpm --dir lab/tools/coding-agents install --frozen-lockfile`;
}
export const agentVersion = (agent: CodingAgent) =>
  pins.dependencies[agent.package];

export async function shellSettings(root: string, printed: string) {
  const file = join(root, 'gyblos-shell.sh');
  await writeFile(
    file,
    printed
      .split('\n')
      .filter((line) => /^(export|unset) /.test(line))
      .join('\n') + '\n',
  );
  return file;
}
