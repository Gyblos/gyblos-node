import { createHash } from 'node:crypto';

import { Tokenizer } from '@huggingface/tokenizers';

import type { ChatMessage } from '@gyblos/protocol/chat';
import {
  FREE_CHAT_ROLES,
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

import { renderChat } from './model';
import { renderQwen4Conversation } from './qwen4-template';
import { renderQwen36Conversation } from './qwen36-template';
import { qwenStablePrefix } from './stable-prefix';
import { qwenStreamCounter } from './stream-counter';
import {
  renderAssistantOutput,
  renderInferenceConversation,
} from './tool-template';

export type ModelTokenizer = ChatTokenizer;

interface ControlSegment {
  text: string;
  controlToken: boolean;
}

type RenderedTokens = string | readonly ControlSegment[];

interface TokenizerRenderer {
  input(prompt: string): RenderedTokens;
  chat(
    messages: readonly ToolChatMessage[],
    tools?: readonly ToolDefinition[],
    toolChoice?: ToolChoice,
  ): RenderedTokens;
  output?(text: string, toolCalls?: readonly ToolCall[]): string;
  stablePrefix?: NonNullable<ChatTokenizer['stablePrefix']>;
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
      streamCounter: () => qwenStreamCounter(count),
    }),
    [TOKENIZER_PROFILES.QWEN3_6_TEXT]: () => ({
      input: (prompt) =>
        renderQwen36Conversation([{ role: 'user', content: prompt }]),
      chat: (messages) => {
        if (!textOnly(messages))
          throw new Error('Unsupported conversation for the chat template.');
        return renderQwen36Conversation(messages);
      },
    }),
    [TOKENIZER_PROFILES.QWEN4_TEXT_OFF]: () => ({
      input: (prompt) =>
        renderQwen4Conversation([
          { role: FREE_CHAT_ROLES.USER, content: prompt },
        ]),
      chat: (messages) => {
        if (!textOnly(messages))
          throw new Error('Unsupported conversation for the chat template.');
        return renderQwen4Conversation(messages);
      },
    }),
  });

function textOnly(
  messages: readonly ToolChatMessage[],
): messages is readonly ChatMessage[] {
  return messages.every(
    (message) =>
      message.role !== TOOL_ROLE &&
      !('toolCalls' in message) &&
      !('tool_calls' in message) &&
      !('reasoning' in message) &&
      !('reasoning_content' in message),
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
      throw new Error('Public tokenizer artifact hash mismatch.');
    }
  }
  const tokenizerJson = JSON.parse(artifacts.tokenizer);
  const controlTokens = new Set<string>(
    Array.isArray(tokenizerJson.added_tokens)
      ? tokenizerJson.added_tokens
          .map((token: { content?: unknown }) => token.content)
          .filter(
            (content: unknown): content is string =>
              typeof content === 'string',
          )
      : [],
  );
  if (tokenizerProfileSpec(pin.meteringProfile).controlSegments)
    tokenizerJson.added_tokens = [];
  return {
    tokenizer: new Tokenizer(tokenizerJson, JSON.parse(artifacts.config)),
    controlTokens,
  };
}

function requiredCapability<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error('Tokenizer metering profile capability mismatch.');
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
  const verified = verifiedTokenizer(artifacts, pin);
  const tokenizer = verified.tokenizer;
  const count = (text: string) =>
    tokenizer.encode(text, { add_special_tokens: false }).ids.length;
  const spec = tokenizerProfileSpec(pin.meteringProfile);
  const factory = RENDERERS[spec.renderer];
  if (!factory) throw new Error('Unsupported tokenizer metering profile.');
  const renderer = factory(count);
  const countRendered = (rendered: RenderedTokens) => {
    if (typeof rendered === 'string') return count(rendered);
    return rendered.reduce((total, segment) => {
      if (!segment.controlToken) return total + count(segment.text);
      if (!verified.controlTokens.has(segment.text))
        throw new Error('Tokenizer metering profile capability mismatch.');
      return total + 1;
    }, 0);
  };
  const output = spec.output.assistantTemplate
    ? requiredCapability(renderer.output)
    : undefined;
  const stablePrefix = spec.output.certifiedPrefix
    ? requiredCapability(renderer.stablePrefix)
    : undefined;
  const streamCounter = spec.output.streamCounter
    ? requiredCapability(renderer.streamCounter)
    : undefined;
  return {
    count,
    input: (prompt) => countRendered(renderer.input(prompt)),
    chat: (messages, tools, choice) => {
      if (
        !spec.input.tools &&
        (tools?.length || choice !== undefined || !textOnly(messages))
      )
        throw new Error('Unsupported conversation for the chat template.');
      return countRendered(renderer.chat(messages, tools, choice));
    },
    ...(output
      ? { output: (text, toolCalls) => count(output(text, toolCalls)) }
      : {}),
    ...(stablePrefix ? { stablePrefix } : {}),
    ...(streamCounter ? { streamCounter } : {}),
  };
}
