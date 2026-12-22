import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import { rolePathIn } from '@gyblos/config';
import {
  AGENT_SETUP,
  AGENT_TOOLS,
  type AgentEndpoint,
  type AgentModel,
  type AgentTool,
} from '@gyblos/node/agent-setup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { readPrivateFile } from '@gyblos/runtime/private-file';

const MODELS_MS = 10_000;

type Limits = Pick<AgentModel, 'maxOutputTokens'> & { contextTokens: number };

function limitsOf(row: unknown): [string, Limits][] {
  if (typeof row !== 'object' || row === null) return [];
  if (!('id' in row) || typeof row.id !== 'string') return [];
  if (!('context_length' in row) || !('max_output_tokens' in row)) return [];
  const { context_length: context, max_output_tokens: output } = row;
  if (!Number.isSafeInteger(context) || !Number.isSafeInteger(output))
    return [];
  const contextTokens = Number(context);
  if (contextTokens < 2 || contextTokens > AGENT_SETUP.maxContextTokens)
    return [];
  const maxOutputTokens = Math.min(
    Number(output),
    Math.floor(contextTokens / 2),
  );
  return [[row.id, { contextTokens, maxOutputTokens }]];
}

export async function runningBuyerLimits(
  origin: string,
  environment: NodeJS.ProcessEnv,
): Promise<ReadonlyMap<string, Limits>> {
  try {
    const token = await readPrivateFile(
      rolePathIn(environment, P2P_ROLES.BUYER, PAID_BUYER.tokenFile),
      PAID_BUYER.tokenFileBytes,
    );
    if (token === undefined) return new Map();
    const response = await fetch(origin + CHAT_ROUTES.models, {
      headers: { authorization: `${PAID_BUYER.authScheme} ${token.trimEnd()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(MODELS_MS),
    });
    const list: unknown = await response.json();
    if (typeof list !== 'object' || list === null || !('data' in list))
      return new Map();
    return new Map(Array.isArray(list.data) ? list.data.flatMap(limitsOf) : []);
  } catch {
    return new Map();
  }
}

export function contextNotices(tool: AgentTool, { models }: AgentEndpoint) {
  const known = models.flatMap(({ contextTokens }) => contextTokens ?? []);
  const { contextTokens, claudeContextTokens } = AGENT_SETUP;
  return [
    ...(known.length < models.length
      ? [
          `The context size of the sellers is not known, so this uses ${contextTokens} tokens. Start the buyer with \`gyblos buyer start\` and run this command again, or pass --context <tokens>.`,
        ]
      : []),
    ...(tool === AGENT_TOOLS.CLAUDE_CODE &&
    !known.some((tokens) => tokens >= claudeContextTokens)
      ? [
          `Claude Code needs a model with at least ${claudeContextTokens} tokens of context: with less it answers "Prompt is too long" to everything.`,
        ]
      : []),
  ];
}
