// `pnpm buyer:agent <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>]`: prints
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';

import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { catalogServed, listCatalogRoutes } from '@gyblos/buyer/catalog-routes';
import { BUYER_COMMANDS } from '@gyblos/buyer/command-constants';
import { endpointRoutes, type ModelRoute } from '@gyblos/buyer/model-routes';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { LOCALHOST, PORTS } from '@gyblos/config';
import { buyerTransport, type BuyerTransport } from '@gyblos/config/network';
import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  AgentSetupError,
  type AgentEndpoint,
  type AgentTool,
} from '@gyblos/node/agent-setup';
import { agentText, writeAgentFile } from '@gyblos/node/agent-setup-host';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { contextNotices, runningBuyerLimits } from './buyer-agent-limits';
import { settingsFailure } from './buyer-home-failure';
import { missingBuyer } from './buyer-home-state';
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
    (error: unknown) => {
      if (error instanceof BuyerSelectionError) throw error;
      return undefined;
    },
  );
  if (!config) throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  const routes =
    config.discovery && catalogServed(config)
      ? await catalogAgentRoutes(
          config.request,
          { ...config.discovery, transport: buyerTransport(environment) },
          config.models,
        )
      : endpointRoutes({
          selection: config.request.selection,
          maxTokens: config.request.maxTokens,
          ...(config.models ? { models: config.models } : {}),
        });
  const origin = `http://${LOCALHOST}:${PORTS.buyerProxy}`;
  const limits = options.context
    ? undefined
    : await runningBuyerLimits(origin, environment);
  return {
    origin,
    models: routes.map((route) => ({
      id: route.id,
      maxOutputTokens: route.maxTokens,
      ...(options.context
        ? { contextTokens: options.context }
        : limits?.get(route.id)),
    })),
    ...(options.tokenEnv ? { tokenEnv: options.tokenEnv } : {}),
  };
}

async function catalogAgentRoutes(
  request: BuyerSelectionConfig['request'],
  discovery: { baseUrl: string; paidAuto?: true; transport: BuyerTransport },
  configured?: readonly ModelRoute[],
): Promise<readonly ModelRoute[]> {
  return listCatalogRoutes(request, discovery, configured).catch(() => {
    throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  });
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
      (context !== undefined &&
        (!Number.isSafeInteger(context) || context < 1)) ||
      (values['token-env'] !== undefined &&
        !AGENT_SETUP.envPattern.test(values['token-env']))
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
    if (!json) nextSteps(tool, endpoint);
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
    const invalid = await settingsFailure(error, process.env);
    const home = invalid ?? (await missingBuyer(process.env));
    const code =
      invalid?.code ??
      (error instanceof AgentSetupError ? error.code : AGENT_ERRORS.WRITE);
    const message = home?.cause ?? failure(error);
    if (json) {
      process.exitCode = jsonFailure(
        output,
        home?.entry ?? failureEntry(code),
        message,
        EXIT.failure,
        { code },
      );
      return;
    }
    console.error(message);
    process.exitCode = EXIT.failure;
  }
}

function nextSteps(tool: AgentTool, endpoint: AgentEndpoint) {
  console.log(NEXT[tool]);
  for (const notice of contextNotices(tool, endpoint)) console.error(notice);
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
