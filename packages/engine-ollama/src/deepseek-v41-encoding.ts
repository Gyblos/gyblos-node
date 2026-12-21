import type { ChatMessage } from '@gyblos/protocol/chat';

import { MODEL_LIMITS } from './constants';

const BOS = '<｜begin▁of▁sentence｜>';
const EOS = '<｜end▁of▁sentence｜>';
const SYSTEM = '<｜System｜>';
const USER = '<｜User｜>';
const ASSISTANT = '<｜Assistant｜>';
const THINKING_END = '</think>';
const CONTROL =
  /<｜[^｜\n]*｜>|<\|[^|\n]*\|>|<\/?think>|｜DSML｜|<\/?tool_result>|<\/?image>/u;

function text(content: string) {
  if (CONTROL.test(content))
    throw new Error('Unsupported content for the chat template.');
  return content;
}

export function renderDeepSeekV41Conversation(
  messages: readonly ChatMessage[],
): string {
  if (!messages.length) throw new Error('No messages provided.');

  let rendered = BOS;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') {
      if (index !== 0)
        throw new Error('System message must be at the beginning.');
      rendered += SYSTEM + text(message.content);
      continue;
    }
    if (message.role === 'user') {
      rendered += USER + text(message.content);
      if (
        index + 1 === messages.length ||
        messages[index + 1]!.role === 'assistant'
      )
        rendered += ASSISTANT + THINKING_END;
      continue;
    }
    if (message.role !== 'assistant')
      throw new Error('Unexpected message role.');
    rendered += text(message.content) + EOS;
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw new Error('Unsupported conversation for the chat template.');
  return rendered;
}
