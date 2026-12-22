import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';

import {
  OPENAI_HOST,
  OPENAI_NO_REASONING_EFFORT,
  OPENAI_THINKING_BUDGETS,
  OPENAI_THINKING_SWITCHES,
  type OpenAiThinkingSwitch,
} from './constants';
import type { OpenAiEngineSettings } from './engine';
import { openAiMessages, openAiTools } from './tools';

// OpenAI's own API and its regional hosts (eu.api.openai.com).
const isOpenAi = (base: string) => {
  const host = new URL(base).hostname.replace(/\.$/, '');
  return host === OPENAI_HOST || host.endsWith(`.${OPENAI_HOST}`);
};

// vLLM, SGLang and llama.cpp honor the template switch; Ollama's /v1 ignores it and turns thinking
// off from reasoning effort "none" instead. Each server ignores the other's field. LM Studio
// honors neither, so thinking must be off there (docs/configuration.md).
function thinkingFields(
  thinking: OpenAiThinkingSwitch | undefined,
  level: ReasoningLevel,
) {
  if (thinking === OPENAI_THINKING_SWITCHES.ENABLE_THINKING)
    return level === REASONING_LEVELS.OFF
      ? { enable_thinking: false }
      : {
          enable_thinking: true,
          thinking_budget: OPENAI_THINKING_BUDGETS[level],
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

export const completionRequest = (
  settings: OpenAiEngineSettings,
  input: EngineInput,
  messages: Parameters<typeof openAiMessages>[0],
  runningCounts = false,
) => ({
  model: settings.model,
  messages: openAiMessages(messages),
  ...openAiTools(input.tools, input.toolChoice),
  // OpenAI's own API takes the newer name, which its reasoning models require; compatible
  // servers take max_tokens.
  [isOpenAi(settings.base) ? 'max_completion_tokens' : 'max_tokens']:
    input.maxTokens,
  stream: true,
  stream_options: {
    include_usage: true,
    ...(runningCounts ? { continuous_usage_stats: true } : {}),
  },
  ...thinkingFields(settings.thinking, input.reasoning ?? REASONING_LEVELS.OFF),
});
