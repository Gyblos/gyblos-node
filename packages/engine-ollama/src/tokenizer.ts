import { createHash } from 'node:crypto';

import { Tokenizer } from '@huggingface/tokenizers';

import type { ChatMessage } from '@gyblos/protocol/chat';
import {
  ENGINE_ERROR_CODES,
  TOKENIZER_PROFILES,
  type TokenizerProfile,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import {
  pinnedTokenizerUsesChatTemplate,
  tokenizerProfileSpec,
  type PublicTokenizer,
} from '@gyblos/protocol/models';
import {
  TOOL_ROLE,
  type ToolCall,
  type ToolChatMessage,
  type ToolChoice,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { qwenStablePrefixTracker } from './checkpoint-prefix';
import {
  renderDeepSeekV41Conversation,
  renderDeepSeekV41Output,
} from './deepseek-v41-encoding';
import { renderChat } from './model';
import { renderQwen36Conversation } from './qwen36-template';
import { qwenStablePrefix } from './stable-prefix';
import { qwenStreamCounter } from './stream-counter';
import { TokenizerError } from './tokenizer-error';
import {
  renderAssistantOutput,
  renderInferenceConversation,
} from './tool-template';

export type ModelTokenizer = ChatTokenizer;

interface TokenizerRenderer {
  input(prompt: string): string;
  chat(
    messages: readonly ToolChatMessage[],
    tools?: readonly ToolDefinition[],
    toolChoice?: ToolChoice,
  ): string;
  output?(text: string, toolCalls?: readonly ToolCall[]): string;
  stablePrefix?: NonNullable<ChatTokenizer['stablePrefix']>;
  stablePrefixTracker?: NonNullable<ChatTokenizer['stablePrefixTracker']>;
  streamCounter?: NonNullable<ChatTokenizer['streamCounter']>;
}

type RendererFactory = (count: (text: string) => number) => TokenizerRenderer;

function textOnlyRenderer(
  render: (messages: readonly ChatMessage[]) => string,
): Pick<TokenizerRenderer, 'input' | 'chat'> {
  return {
    input: (prompt) => render([{ role: 'user', content: prompt }]),
    chat: (messages) => {
      if (!textOnly(messages))
        throw new TokenizerError(
          ENGINE_ERROR_CODES.REJECTED,
          'Unsupported conversation for the chat template.',
        );
      return render(messages);
    },
  };
}

const RENDERERS: Readonly<Partial<Record<TokenizerProfile, RendererFactory>>> =
  Object.freeze({
    [TOKENIZER_PROFILES.QWEN3]: (count) => ({
      input: renderChat,
      chat: (messages, tools, choice) =>
        renderInferenceConversation(messages, tools, choice).prompt,
      output: renderAssistantOutput,
      stablePrefix: (text, targetTokens) =>
        qwenStablePrefix(count, text, targetTokens),
      stablePrefixTracker: () => qwenStablePrefixTracker(count),
      streamCounter: () => qwenStreamCounter(count),
    }),
    [TOKENIZER_PROFILES.QWEN3_6_TEXT]: (count) => ({
      ...textOnlyRenderer(renderQwen36Conversation),
      streamCounter: () => qwenStreamCounter(count),
    }),
    [TOKENIZER_PROFILES.DEEPSEEK_V41]: (count) => ({
      input: (prompt) =>
        renderDeepSeekV41Conversation([{ role: 'user', content: prompt }]),
      chat: renderDeepSeekV41Conversation,
      output: renderDeepSeekV41Output,
      streamCounter: () => qwenStreamCounter(count),
    }),
  });

function textOnly(
  messages: readonly ToolChatMessage[],
): messages is readonly ChatMessage[] {
  return messages.every(
    (message) => message.role !== TOOL_ROLE && !('toolCalls' in message),
  );
}

function verifiedTokenizer(
  artifacts: {
    tokenizer: string;
    config: string;
    chatTemplate?: string;
  },
  pin: Readonly<PublicTokenizer>,
) {
  const required: Array<[string | undefined, string]> = [
    [artifacts.tokenizer, pin.sha256],
    [artifacts.config, pin.configSha256],
  ];
  if (pinnedTokenizerUsesChatTemplate(pin))
    required.push([artifacts.chatTemplate, pin.chatTemplateSha256!]);
  for (const [body, expected] of required) {
    if (
      body === undefined ||
      createHash('sha256').update(body).digest('hex') !== expected
    ) {
      throw new TokenizerError(
        ENGINE_ERROR_CODES.INVALID_RESPONSE,
        'Public tokenizer artifact hash mismatch.',
      );
    }
  }
  return new Tokenizer(
    JSON.parse(artifacts.tokenizer),
    JSON.parse(artifacts.config),
  );
}

function requiredCapability<T>(value: T | undefined): T {
  if (value === undefined)
    throw new TokenizerError(
      ENGINE_ERROR_CODES.INVALID_RESPONSE,
      'Tokenizer metering profile capability mismatch.',
    );
  return value;
}

export function createModelTokenizer(
  artifacts: {
    tokenizer: string;
    config: string;
    chatTemplate?: string;
  },
  pin: Readonly<PublicTokenizer>,
): ChatTokenizer {
  const tokenizer = verifiedTokenizer(artifacts, pin);
  const count = (text: string) =>
    tokenizer.encode(text, { add_special_tokens: false }).ids.length;
  const spec = tokenizerProfileSpec(pin.meteringProfile);
  const factory = RENDERERS[spec.renderer];
  if (!factory)
    throw new TokenizerError(
      ENGINE_ERROR_CODES.REJECTED,
      'Unsupported tokenizer metering profile.',
    );
  const renderer = factory(count);
  const output = spec.output.assistantTemplate
    ? requiredCapability(renderer.output)
    : undefined;
  const stablePrefix = spec.output.certifiedPrefix
    ? requiredCapability(renderer.stablePrefix)
    : undefined;
  const stablePrefixTracker = spec.output.certifiedPrefix
    ? requiredCapability(renderer.stablePrefixTracker)
    : undefined;
  const streamCounter = spec.output.streamCounter
    ? requiredCapability(renderer.streamCounter)
    : undefined;
  return {
    count,
    input: (prompt) => count(renderer.input(prompt)),
    chat: (messages, tools, choice) => {
      if (
        !spec.input.tools &&
        (tools?.length || choice !== undefined || !textOnly(messages))
      )
        throw new TokenizerError(
          ENGINE_ERROR_CODES.REJECTED,
          'Unsupported conversation for the chat template.',
        );
      return count(renderer.chat(messages, tools, choice));
    },
    ...(output
      ? { output: (text, toolCalls) => count(output(text, toolCalls)) }
      : {}),
    ...(stablePrefix ? { stablePrefix } : {}),
    ...(stablePrefixTracker ? { stablePrefixTracker } : {}),
    ...(streamCounter ? { streamCounter } : {}),
  };
}
