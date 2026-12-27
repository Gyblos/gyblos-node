import type { ChatMessage } from '@gyblos/protocol/chat';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

import { MODEL_LIMITS } from './constants';
import { TokenizerError } from './tokenizer-error';

function rejected(message: string) {
  return new TokenizerError(ENGINE_ERROR_CODES.REJECTED, message);
}

const CONTROL = /<\|[^|\n]*\|>|<\/?think>|<\/?tool_call>|<\/?tool_response>/;
const PYTHON_WHITESPACE =
  '\\t\\n\\x0B\\x0C\\r\\x1C-\\x1F \\x85\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const PYTHON_SPACE = new RegExp(`[${PYTHON_WHITESPACE}]`, 'u');

function pythonTrim(content: string) {
  let start = 0;
  let end = content.length;
  while (start < end && PYTHON_SPACE.test(content[start]!)) start++;
  while (end > start && PYTHON_SPACE.test(content[end - 1]!)) end--;
  return content.slice(start, end);
}

function text(content: string) {
  const trimmed = pythonTrim(content);
  if (CONTROL.test(trimmed))
    throw rejected('Unsupported content for the chat template.');
  return trimmed;
}

export function renderQwen36Conversation(
  messages: readonly ChatMessage[],
): string {
  if (!messages.length) throw rejected('No messages provided.');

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
  if (multiStepTool) throw rejected('No user query found in messages.');

  let rendered = '';
  if (messages[0]!.role === 'system')
    rendered += `<|im_start|>system\n${text(messages[0]!.content)}<|im_end|>\n`;

  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') {
      if (index !== 0)
        throw rejected('System message must be at the beginning.');
      continue;
    }
    const content = text(message.content);
    if (message.role === 'user') {
      rendered += `<|im_start|>user\n${content}<|im_end|>\n`;
      continue;
    }
    if (message.role !== 'assistant')
      throw rejected('Unexpected message role.');
    rendered += '<|im_start|>assistant\n';
    if (index > lastQueryIndex) rendered += '<think>\n\n</think>\n\n';
    rendered += `${content}<|im_end|>\n`;
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw rejected('Unsupported conversation for the chat template.');
  return `${rendered}<|im_start|>assistant\n<think>\n\n</think>\n\n`;
}
