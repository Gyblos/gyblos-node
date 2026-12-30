// Validates one config.toml [[offers]] engine table: kind, URL, the API key's environment variable name,
// the upstream model name and, for remote kinds whose APIs do not report it, the context size. Values
// are checked, never echoed.
import {
  OPENAI_THINKING_SWITCHES,
  type OpenAiThinkingSwitch,
} from '@gyblos/engine-openai/constants';
import {
  ENGINE_KINDS,
  REASONING_LEVELS,
  type EngineKind,
} from '@gyblos/protocol/constants';

import { NODE_CONFIG_ISSUE_CODES, NODE_CONFIG_LIMITS } from './constants';
import {
  ENGINE_URL_POLICY,
  envName,
  flag,
  integer,
  oneOf,
  optional,
  requiredField,
  serviceUrl,
  table,
  text,
  unknownKeys,
  withoutUndefined,
  type ConfigPath,
  type IssueList,
} from './node-config-fields';

export interface OfferEngine {
  kind: EngineKind;
  url: string;
  apiKeyEnv?: string;
  upstreamModel?: string;
  // Required for remote engine kinds, whose APIs do not report it; optional for Ollama, whose num_ctx it
  // sets.
  contextTokens?: number;
  thinking?: OpenAiThinkingSwitch;
  promptCache?: boolean;
  streamOptions?: boolean;
}

const ENGINE_KEYS = [
  'kind',
  'url',
  'api_key_env',
  'upstream_model',
  'context_tokens',
  'thinking',
  'prompt_cache',
  'stream_options',
];

const REMOVED_ENGINE_KEYS = ['disable_thinking'] as const;
const REMOVED_KEY_REPLACEMENT = `thinking = "${OPENAI_THINKING_SWITCHES.ENABLE_THINKING}" (hosted) or "${OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE}" (local), and reasoning = ["${REASONING_LEVELS.OFF}"]`;

export function offerEngine(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
): OfferEngine | undefined {
  const engine = table(value, path, issues);
  if (!engine) return undefined;
  const mark = issues.mark();
  const kind = requiredField(engine, 'kind', path, issues, (item, at) =>
    oneOf(item, Object.values(ENGINE_KINDS), at, issues),
  );
  const url = requiredField(engine, 'url', path, issues, (item, at) =>
    serviceUrl(item, at, issues, ENGINE_URL_POLICY),
  );
  const apiKeyEnv = optional(engine, 'api_key_env', path, (item, at) =>
    envName(item, at, issues),
  );
  const upstreamModel = optional(engine, 'upstream_model', path, (item, at) =>
    text(item, at, issues, NODE_CONFIG_LIMITS.upstreamModelCharacters),
  );
  const contextTokens = optional(engine, 'context_tokens', path, (item, at) =>
    contextSize(item, at, issues),
  );
  const thinking = optional(engine, 'thinking', path, (item, at) =>
    oneOf(item, Object.values(OPENAI_THINKING_SWITCHES), at, issues),
  );
  const promptCache = optional(engine, 'prompt_cache', path, (item, at) =>
    flag(item, at, issues),
  );
  const streamOptions = optional(engine, 'stream_options', path, (item, at) =>
    flag(item, at, issues),
  );
  unknownKeys(engine, path, [...ENGINE_KEYS, ...REMOVED_ENGINE_KEYS], issues);
  for (const key of REMOVED_ENGINE_KEYS)
    if (Object.hasOwn(engine, key))
      issues.add(
        NODE_CONFIG_ISSUE_CODES.REMOVED_KEY,
        [...path, key],
        REMOVED_KEY_REPLACEMENT,
      );
  if (!issues.cleanSince(mark) || kind === undefined || url === undefined)
    return undefined;
  // Remote APIs do not report their context size; Ollama's is the num_ctx the seller chooses, with a
  // default (engine-ollama GENERATION.numCtx).
  if (kind !== ENGINE_KINDS.OLLAMA && contextTokens === undefined)
    return issues.add(NODE_CONFIG_ISSUE_CODES.MISSING_KEY, [
      ...path,
      'context_tokens',
    ]);
  if (thinking !== undefined && kind !== ENGINE_KINDS.OPENAI)
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, [
      ...path,
      'thinking',
    ]);
  if (streamOptions !== undefined && kind !== ENGINE_KINDS.OPENAI)
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, [
      ...path,
      'stream_options',
    ]);
  if (promptCache !== undefined && kind === ENGINE_KINDS.OLLAMA)
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, [
      ...path,
      'prompt_cache',
    ]);
  return withoutUndefined({
    kind,
    url,
    apiKeyEnv,
    upstreamModel,
    contextTokens,
    thinking,
    promptCache,
    streamOptions,
  });
}

// A TOML integer within the context bounds.
function contextSize(value: unknown, path: ConfigPath, issues: IssueList) {
  const size = integer(value, path, issues);
  if (size === undefined) return undefined;
  if (
    size < BigInt(NODE_CONFIG_LIMITS.minContextTokens) ||
    size > BigInt(NODE_CONFIG_LIMITS.maxContextTokens)
  )
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, path);
  return Number(size);
}
