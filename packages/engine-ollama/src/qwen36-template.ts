import type { ChatMessage } from '@gyblos/protocol/chat';

import { MODEL_LIMITS } from './constants';
import { pythonTrim } from './python-trim';

const CONTROL = /<\|[^|\n]*\|>|<\/?think>|<\/?tool_call>|<\/?tool_response>/;

function text(content: string) {
  const trimmed = pythonTrim(content);
  if (CONTROL.test(trimmed))
    throw new Error('Unsupported content for the chat template.');
  return trimmed;
}

export function renderQwen36Conversation(
  messages: readonly ChatMessage[],
): string {
  if (!messages.length) throw new Error('No messages provided.');

  let multiStepTool = true;
  let lastQueryIndex = messages.length - 1;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (!multiStepTool || message.role !== 'user') continue;
    const content = text(message.content);
    const toolResponse =
      content.startsWith('<tool_response>') &&
      content.endsWith('</tool_response>');
    if (!toolResponse) {
      multiStepTool = false;
      lastQueryIndex = index;
    }
  }
  if (multiStepTool) throw new Error('No user query found in messages.');

  let rendered = '';
  if (messages[0]!.role === 'system')
    rendered += `<|im_start|>system\n${text(messages[0]!.content)}<|im_end|>\n`;

  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') {
      if (index !== 0)
        throw new Error('System message must be at the beginning.');
      continue;
    }
    const content = text(message.content);
    if (message.role === 'user') {
      rendered += `<|im_start|>user\n${content}<|im_end|>\n`;
      continue;
    }
    if (message.role !== 'assistant')
      throw new Error('Unexpected message role.');
    rendered += '<|im_start|>assistant\n';
    if (index > lastQueryIndex) rendered += '<think>\n\n</think>\n\n';
    rendered += `${content}<|im_end|>\n`;
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw new Error('Unsupported conversation for the chat template.');
  return `${rendered}<|im_start|>assistant\n<think>\n\n</think>\n\n`;
}
