import { buyerKnowsToken } from '@gyblos/buyer/buyer-proof';
import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import { rolePathIn } from '@gyblos/config';
import { boundedText } from '@gyblos/core/engine-http';
import {
  AGENT_SETUP,
  AGENT_TOOLS,
  claudeCodeModels,
  type AgentEndpoint,
  type AgentModel,
  type AgentTool,
} from '@gyblos/node/agent-setup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { readPrivateFile } from '@gyblos/runtime/private-file';

const MODELS = { timeoutMs: 10_000, maxBytes: 262_144 } as const;

type Limits = Pick<AgentModel, 'maxOutputTokens'> & { contextTokens: number };

function limitsOf(row: unknown): [string, Limits][] {
  if (typeof row !== 'object' || row === null) return [];
  if (!('id' in row) || typeof row.id !== 'string') return [];
  if (!('context_length' in row) || !('max_output_tokens' in row)) return [];
  const { context_length: context, max_output_tokens: output } = row;
  if (!Number.isSafeInteger(context) || !Number.isSafeInteger(output))
    return [];
  const contextTokens = Number(context);
  if (
    Number(output) < 1 ||
    contextTokens < 2 ||
    contextTokens > AGENT_SETUP.maxContextTokens
  )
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
    const text = await readPrivateFile(
      rolePathIn(environment, P2P_ROLES.BUYER, PAID_BUYER.tokenFile),
      PAID_BUYER.tokenFileBytes,
    );
    if (text === undefined) return new Map();
    const token = text.trimEnd();
    const signal = AbortSignal.timeout(MODELS.timeoutMs);
    if (!(await buyerKnowsToken(origin, token, signal))) return new Map();
    const response = await fetch(origin + CHAT_ROUTES.models, {
      headers: { authorization: `${PAID_BUYER.authScheme} ${token}` },
      redirect: 'error',
      signal,
    });
    if (!response.ok) return new Map();
    const list: unknown = JSON.parse(
      await boundedText(response, MODELS.maxBytes),
    );
    if (typeof list !== 'object' || list === null || !('data' in list))
      return new Map();
    return new Map(Array.isArray(list.data) ? list.data.flatMap(limitsOf) : []);
  } catch {
    return new Map();
  }
}

export function contextNotices(tool: AgentTool, { models }: AgentEndpoint) {
  const { contextTokens, claudeContextTokens } = AGENT_SETUP;
  const unknown = models.filter((model) => model.contextTokens === undefined);
  const claude = claudeCodeModels(models);
  const names = (list: readonly AgentModel[]) =>
    list.map(({ id }) => id).join(', ');
  const claudeNeeds = `Claude Code needs a model with at least ${claudeContextTokens} tokens of context`;
  return [
    ...(unknown.length
      ? [
          `The context size of ${unknown.length < models.length ? names(unknown) : 'the sellers'} is not known, so this uses ${contextTokens} tokens. Run this command again while the buyer is running (\`gyblos buyer start\`), or pass --context <tokens>.`,
        ]
      : []),
    ...(tool !== AGENT_TOOLS.CLAUDE_CODE
      ? []
      : claude.length < models.length
        ? [
            `${claudeNeeds}, so these settings leave out ${names(models.filter((model) => !claude.includes(model)))}.`,
          ]
        : claude.some(
              (model) =>
                (model.contextTokens ?? contextTokens) >= claudeContextTokens,
            )
          ? []
          : [
              `${claudeNeeds}: with less it answers "Prompt is too long" to everything.`,
            ]),
  ];
}
