import { createHash } from 'node:crypto';

import { Tokenizer } from '@huggingface/tokenizers';

import type { ChatMessage } from '@gyblos/protocol/chat';
import { TOKENIZER_PROFILES } from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { PublicTokenizer } from '@gyblos/protocol/models';
import { TOOL_ROLE, type ToolChatMessage } from '@gyblos/protocol/tools';

import { renderChat } from './model';
import { renderQwen36Conversation } from './qwen36-template';
import { qwenStablePrefix } from './stable-prefix';
import { qwenStreamCounter } from './stream-counter';
import {
  renderAssistantOutput,
  renderInferenceConversation,
} from './tool-template';

export type ModelTokenizer = ChatTokenizer;

function textOnly(
  messages: readonly ToolChatMessage[],
): messages is readonly ChatMessage[] {
  return messages.every(
    (message) => message.role !== TOOL_ROLE && !('toolCalls' in message),
  );
}

export function createModelTokenizer(
  artifacts: {
    tokenizer: string;
    config: string;
    chatTemplate?: string;
  },
  pin: Readonly<PublicTokenizer>,
): ChatTokenizer {
  const required: Array<[string | undefined, string]> = [
    [artifacts.tokenizer, pin.sha256],
    [artifacts.config, pin.configSha256],
  ];
  if (pin.chatTemplateSha256 !== null)
    required.push([artifacts.chatTemplate, pin.chatTemplateSha256]);
  for (const [body, expected] of required) {
    if (
      body === undefined ||
      createHash('sha256').update(body).digest('hex') !== expected
    ) {
      throw new Error('Public tokenizer artifact hash mismatch.');
    }
  }
  const tokenizer = new Tokenizer(
    JSON.parse(artifacts.tokenizer),
    JSON.parse(artifacts.config),
  );
  const count = (text: string) =>
    tokenizer.encode(text, { add_special_tokens: false }).ids.length;

  if (pin.meteringProfile === TOKENIZER_PROFILES.QWEN3)
    return {
      count,
      stablePrefix: (text: string, targetTokens?: number) =>
        qwenStablePrefix(count, text, targetTokens),
      streamCounter: () => qwenStreamCounter(count),
      input: (prompt: string) => count(renderChat(prompt)),
      // Tools count as the template renders them; without tools or tool turns, as the text template.
      chat: (messages, tools, choice) =>
        count(renderInferenceConversation(messages, tools, choice).prompt),
      output: (text, toolCalls) =>
        count(renderAssistantOutput(text, toolCalls)),
    };

  if (pin.meteringProfile === TOKENIZER_PROFILES.QWEN3_6_TEXT)
    return {
      count,
      input: (prompt: string) =>
        count(renderQwen36Conversation([{ role: 'user', content: prompt }])),
      chat: (messages, tools, choice) => {
        if (tools?.length || choice !== undefined || !textOnly(messages))
          throw new Error('Unsupported conversation for the chat template.');
        return count(renderQwen36Conversation(messages));
      },
    };

  throw new Error('Unsupported tokenizer metering profile.');
}
