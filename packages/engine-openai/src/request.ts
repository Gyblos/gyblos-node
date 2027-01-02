import {
  REASONING_LEVELS,
  REQUEST_OPTIONS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';
import {
  asksOneToolCall,
  optionValues,
  type RequestOptions,
} from '@gyblos/protocol/request-options';

import { conversationCacheKey } from './cache-key';
import {
  MISTRAL_HOST,
  OPENAI_HOST,
  OPENAI_NO_REASONING_EFFORT,
  OPENAI_THINKING_SHARES,
  OPENAI_THINKING_SWITCHES,
  type OpenAiThinkingSwitch,
} from './constants';
import type { OpenAiEngineSettings } from './engine';
import { openAiMessages, openAiTools } from './tools';

const servedBy = (provider: string, base: string) => {
  const host = new URL(base).hostname.replace(/\.$/, '');
  return host === provider || host.endsWith(`.${provider}`);
};
function thinkingFields(
  thinking: OpenAiThinkingSwitch | undefined,
  level: ReasoningLevel,
  maxTokens: number,
) {
  if (thinking === OPENAI_THINKING_SWITCHES.ENABLE_THINKING)
    return level === REASONING_LEVELS.OFF
      ? { enable_thinking: false }
      : {
          enable_thinking: true,
          thinking_budget: Math.max(
            1,
            Math.floor(maxTokens * OPENAI_THINKING_SHARES[level]),
          ),
        };
  if (thinking === OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE)
    return {
      chat_template_kwargs: { enable_thinking: level !== REASONING_LEVELS.OFF },
      reasoning: {
        effort:
          level === REASONING_LEVELS.OFF ? OPENAI_NO_REASONING_EFFORT : level,
      },
    };
  return {};
}

function formatFields(format: RequestOptions['response_format']) {
  if (!format) return {};
  if (format.type === REQUEST_OPTIONS.JSON_OBJECT)
    return { response_format: format };
  const { type, schema, ...named } = format;
  return {
    response_format: {
      type,
      json_schema: { ...named, schema: JSON.parse(schema) as unknown },
    },
  };
}

export const completionRequest = (
  settings: OpenAiEngineSettings,
  input: EngineInput,
  messages: Parameters<typeof openAiMessages>[0],
  runningCounts = false,
) => ({
  model: settings.model,
  messages: openAiMessages(messages),
  ...openAiTools(input.tools, input.toolChoice),
  ...(settings.sendsOneToolCall && input.tools?.length && asksOneToolCall(input)
    ? { [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]: false }
    : {}),
  ...optionValues(input.options),
  ...formatFields(input.options?.response_format),
  [servedBy(OPENAI_HOST, settings.base)
    ? 'max_completion_tokens'
    : 'max_tokens']: input.maxTokens,
  ...(servedBy(MISTRAL_HOST, settings.base)
    ? { prompt_cache_key: conversationCacheKey(messages) }
    : {}),
  stream: true,
  stream_options: {
    include_usage: true,
    ...(runningCounts ? { continuous_usage_stats: true } : {}),
  },
  ...thinkingFields(
    settings.thinking,
    input.reasoning ?? REASONING_LEVELS.OFF,
    input.maxTokens,
  ),
});
