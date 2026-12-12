// `pnpm buyer:agent <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>]`: prints
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';

import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { catalogSettingsFor } from '@gyblos/buyer/catalog-routes';
import { BUYER_COMMANDS } from '@gyblos/buyer/constants';
import { endpointRoutes, type ModelRoute } from '@gyblos/buyer/model-routes';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { LOCALHOST, PORTS } from '@gyblos/config';
import {
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  AgentSetupError,
  type AgentEndpoint,
  type AgentTool,
} from '@gyblos/node/agent-setup';
import { agentText, writeAgentFile } from '@gyblos/node/agent-setup-host';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { AGENT_ERRORS, failureEntry } from './cli-failure';
import {
  jsonArguments,
  jsonFailure,
  jsonSuccess,
  stdoutOutput,
} from './cli-json';
import { EXIT } from './constants';

export { agentText, writeAgentFile } from '@gyblos/node/agent-setup-host';

const USAGE =
  'Usage: gyblos buyer agent <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>] [--json]';

export async function agentEndpoint(
  environment: NodeJS.ProcessEnv,
  options: { context?: number; tokenEnv?: string } = {},
): Promise<AgentEndpoint> {
  const config = await loadBuyerSelectionConfig(environment).catch(
    () => undefined,
  );
  if (!config) throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  const routes =
    config.catalogModels && config.discovery
      ? await catalogAgentRoutes(config.request, config.discovery)
      : endpointRoutes({
          selection: config.request.selection,
          maxTokens: config.request.maxTokens,
          ...(config.models ? { models: config.models } : {}),
        });
  return {
    origin: `http://${LOCALHOST}:${PORTS.buyerProxy}`,
    models: routes.map((route) => ({
      id: route.id,
      maxOutputTokens: route.maxTokens,
      ...(options.context ? { contextTokens: options.context } : {}),
    })),
    ...(options.tokenEnv ? { tokenEnv: options.tokenEnv } : {}),
  };
}

async function catalogAgentRoutes(
  request: BuyerSelectionConfig['request'],
  discovery: { baseUrl: string },
): Promise<readonly ModelRoute[]> {
  const { catalogRoutes } = catalogSettingsFor(request, discovery);
  const routes = await catalogRoutes.routes().catch(() => {
    throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  });
  if (!routes.length) throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  return routes;
}

const NEXT: Record<AgentTool, string> = {
  opencode: 'In OpenCode, pick a gyblos model with /models.',
  pi: 'In pi, pick a gyblos model with /model.',
  codex: 'Run `codex --profile gyblos-<model>` with the model you want.',
  claude:
    'Run these in the shell where you start Claude Code; switch with /model <name>.',
};

const isClaude = (tool: AgentTool): tool is typeof AGENT_TOOLS.CLAUDE_CODE =>
  tool === AGENT_TOOLS.CLAUDE_CODE;

async function writtenFiles(
  tool: Exclude<AgentTool, typeof AGENT_TOOLS.CLAUDE_CODE>,
  endpoint: AgentEndpoint,
  json: boolean,
) {
  const { path, backup, profiles, removed, profileBackups } =
    await writeWithDiagnostics(tool, endpoint);
  if (!json) {
    console.log(
      backup
        ? `Updated ${path} (previous copy: ${backup}).`
        : `Updated ${path}.`,
    );
    for (const profile of profiles ?? []) console.log(`Wrote ${profile}.`);
    for (const profile of profileBackups ?? [])
      console.log(`Saved stale profile backup at ${profile}.`);
    for (const profile of removed ?? [])
      console.log(
        `Removed ${profile} (no longer generated for this endpoint).`,
      );
  }
  return {
    files: [path, ...(profiles ?? [])],
    removed: removed ?? [],
  };
}

function usageFailure(
  output: { stdout: (text: string) => void },
  json: boolean,
) {
  if (json) {
    process.exitCode = jsonFailure(
      output,
      failureEntry(AGENT_ERRORS.USAGE),
      USAGE,
      EXIT.failure,
      { code: AGENT_ERRORS.USAGE },
    );
    return;
  }
  console.error(USAGE);
  process.exitCode = EXIT.failure;
}

export async function main(argv = process.argv.slice(2)) {
  const { json, args } = jsonArguments(argv);
  const output = stdoutOutput();
  let tool: AgentTool;
  let values: { write?: boolean; context?: string; 'token-env'?: string };
  let context: number | undefined;
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        write: { type: 'boolean' },
        context: { type: 'string' },
        'token-env': { type: 'string' },
      },
    });
    tool = parsed.positionals[0] as AgentTool;
    values = parsed.values;
    context =
      parsed.values.context === undefined
        ? undefined
        : Number(parsed.values.context);
    if (
      parsed.positionals.length !== 1 ||
      !Object.values(AGENT_TOOLS).includes(tool) ||
      (context !== undefined && (!Number.isSafeInteger(context) || context < 1))
    )
      return usageFailure(output, json);
  } catch {
    return usageFailure(output, json);
  }
  try {
    const endpoint = await agentEndpoint(process.env, {
      ...(context ? { context } : {}),
      ...(values['token-env'] ? { tokenEnv: values['token-env'] } : {}),
    });
    const writes = values.write === true;
    const written = writes && !isClaude(tool);
    if (writes && isClaude(tool) && !json)
      console.log('Claude Code reads these from your shell; nothing to write.');
    const result =
      writes && !isClaude(tool)
        ? await writtenFiles(tool, endpoint, json)
        : { files: [], removed: [] };
    if (!written && !json) console.log(agentText(tool, endpoint));
    if (!json) console.log(NEXT[tool]);
    if (json)
      process.exitCode = jsonSuccess(output, {
        command: BUYER_COMMANDS.AGENT,
        tool,
        written,
        origin: endpoint.origin,
        models: endpoint.models,
        ...result,
      });
  } catch (error) {
    const code =
      error instanceof AgentSetupError ? error.code : AGENT_ERRORS.WRITE;
    if (json) {
      process.exitCode = jsonFailure(
        output,
        failureEntry(code),
        failure(error),
        EXIT.failure,
        { code },
      );
      return;
    }
    console.error(failure(error));
    process.exitCode = EXIT.failure;
  }
}

async function writeWithDiagnostics(
  tool: Exclude<AgentTool, typeof AGENT_TOOLS.CLAUDE_CODE>,
  endpoint: AgentEndpoint,
) {
  const diagnostics = await openLocalDiagnostics(process.env, P2P_ROLES.BUYER);
  try {
    return await writeAgentFile(
      tool,
      endpoint,
      homedir(),
      process.env,
      diagnostics.write,
    );
  } finally {
    await diagnostics.close().catch(() => undefined);
  }
}

function failure(error: unknown) {
  if (error instanceof AgentSetupError)
    return error.code === AGENT_SETUP_CODES.FILE
      ? 'That file has comments (or is opencode.jsonc), is not plain JSON, already defines gyblos outside the managed block, or a gyblos*.config.toml profile was not written by this command; print the configuration without --write and paste it yourself.'
      : 'Could not read the models from the buyer config.toml; run `gyblos buyer init` first.';
  const { code, path } = error as NodeJS.ErrnoException;
  return code
    ? `Could not write ${path ?? 'the configuration'} (${code}).`
    : 'Could not prepare the configuration.';
}
