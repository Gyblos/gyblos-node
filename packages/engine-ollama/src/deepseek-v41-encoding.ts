import type { ChatMessage } from '@gyblos/protocol/chat';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

import { MODEL_LIMITS } from './constants';
import { TokenizerError } from './tokenizer-error';

function rejected(message: string) {
  return new TokenizerError(ENGINE_ERROR_CODES.REJECTED, message);
}

const BOS = '<｜begin▁of▁sentence｜>';
const EOS = '<｜end▁of▁sentence｜>';
const SYSTEM = '<｜System｜>';
const USER = '<｜User｜>';
const ASSISTANT = '<｜Assistant｜>';
const THINKING_END = '</think>';
const CONTROL =
  /<｜[^｜\n]*｜>|<\|[^|\n]*\|>|<\/?think>|｜DSML｜|<\/?dsml:|<\/?tool_result>|<\/?image>/u;

function text(content: string) {
  if (CONTROL.test(content))
    throw rejected('Unsupported content for the chat template.');
  return content;
}

function mergedUserTurns(messages: readonly ChatMessage[]): ChatMessage[] {
  const merged: ChatMessage[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (message.role === 'user' && previous?.role === 'user') {
      merged[merged.length - 1] = {
        ...previous,
        content: `${previous.content}\n\n${message.content}`,
      };
      continue;
    }
    merged.push({ ...message });
  }
  return merged;
}

export function renderDeepSeekV41Conversation(
  messages: readonly ChatMessage[],
): string {
  if (!messages.length) throw rejected('No messages provided.');

  const turns = mergedUserTurns(messages);
  let rendered = BOS;
  for (const [index, message] of turns.entries()) {
    if (message.role === 'system') {
      if (index !== 0)
        throw rejected('System message must be at the beginning.');
      rendered += SYSTEM + text(message.content);
      continue;
    }
    if (message.role === 'user') {
      rendered += USER + text(message.content);
      if (index + 1 === turns.length || turns[index + 1]!.role === 'assistant')
        rendered += ASSISTANT + THINKING_END;
      continue;
    }
    if (message.role !== 'assistant')
      throw rejected('Unexpected message role.');
    rendered += text(message.content) + EOS;
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw rejected('Unsupported conversation for the chat template.');
  return rendered;
}
