import { createHash } from 'node:crypto';

import { Tokenizer } from '@huggingface/tokenizers';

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
import type {
  ToolCall,
  ToolChatMessage,
  ToolChoice,
  ToolDefinition,
} from '@gyblos/protocol/tools';

import { qwenStablePrefixTracker } from './checkpoint-prefix';
import {
  renderDeepSeekV41Conversation,
  renderDeepSeekV41Output,
} from './deepseek-v41-encoding';
import { renderChat } from './model';
import {
  renderQwen4Conversation,
  renderQwen4Output,
  type Qwen4TemplateSegment,
} from './qwen4-template';
import {
  renderQwen36Conversation,
  renderQwen36Output,
} from './qwen36-template';
import { qwenStablePrefix } from './stable-prefix';
import { qwenStreamCounter } from './stream-counter';
import { TokenizerError } from './tokenizer-error';
import {
  renderAssistantOutput,
  renderInferenceConversation,
} from './tool-template';

export type ModelTokenizer = ChatTokenizer;

type RenderedTokens = string | readonly Qwen4TemplateSegment[];

interface TokenizerRenderer {
  input(prompt: string): RenderedTokens;
  chat(
    messages: readonly ToolChatMessage[],
    tools?: readonly ToolDefinition[],
    toolChoice?: ToolChoice,
  ): RenderedTokens;
  output(text: string, toolCalls?: readonly ToolCall[]): RenderedTokens;
  stablePrefix?: NonNullable<ChatTokenizer['stablePrefix']>;
  stablePrefixTracker?: NonNullable<ChatTokenizer['stablePrefixTracker']>;
  streamCounter?: NonNullable<ChatTokenizer['streamCounter']>;
}

type RendererFactory = (count: (text: string) => number) => TokenizerRenderer;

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
    [TOKENIZER_PROFILES.QWEN3_6]: (count) => ({
      input: (prompt) =>
        renderQwen36Conversation([{ role: 'user', content: prompt }]),
      chat: renderQwen36Conversation,
      output: renderQwen36Output,
      streamCounter: () => qwenStreamCounter(count),
    }),
    [TOKENIZER_PROFILES.DEEPSEEK_V41]: (count) => ({
      input: (prompt) =>
        renderDeepSeekV41Conversation([{ role: 'user', content: prompt }]),
      chat: renderDeepSeekV41Conversation,
      output: renderDeepSeekV41Output,
      streamCounter: () => qwenStreamCounter(count),
    }),
    [TOKENIZER_PROFILES.QWEN4]: (count) => ({
      input: (prompt) =>
        renderQwen4Conversation([{ role: 'user', content: prompt }]),
      chat: renderQwen4Conversation,
      output: renderQwen4Output,
      streamCounter: () => qwenStreamCounter(count),
    }),
  });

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
  const tokenizer = JSON.parse(artifacts.tokenizer);
  if (tokenizerProfileSpec(pin.meteringProfile).controlSegments)
    tokenizer.added_tokens = [];
  return new Tokenizer(tokenizer, JSON.parse(artifacts.config));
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
  const countRendered = (rendered: RenderedTokens) =>
    typeof rendered === 'string'
      ? count(rendered)
      : rendered.reduce(
          (total, { text, controlToken }) =>
            total + (controlToken ? 1 : count(text)),
          0,
        );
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
    input: (prompt) => countRendered(renderer.input(prompt)),
    chat: (messages, tools, choice) =>
      countRendered(renderer.chat(messages, tools, choice)),
    output: (text, toolCalls) =>
      countRendered(renderer.output(text, toolCalls)),
    ...(stablePrefix ? { stablePrefix } : {}),
    ...(stablePrefixTracker ? { stablePrefixTracker } : {}),
    ...(streamCounter ? { streamCounter } : {}),
  };
}
