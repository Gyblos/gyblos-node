import type { ChatMessage } from '@gyblos/protocol/chat';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { MODEL_LIMITS } from './constants';
import { pythonTrim } from './python-trim';

export interface Qwen4TemplateSegment {
  text: string;
  controlToken: boolean;
}

const REASONING_OFF_INSTRUCTION = 'Reasoning effort is set to off.';
const UNSUPPORTED = 'Unsupported conversation for the chat template.';

function push(
  segments: Qwen4TemplateSegment[],
  text: string,
  controlToken: boolean,
) {
  if (text) segments.push({ text, controlToken });
}

function roleStart(
  segments: Qwen4TemplateSegment[],
  role: 'system' | 'user' | 'assistant',
) {
  push(segments, '<|im_start|>', true);
  push(segments, `${role}\n`, false);
}

function roleEnd(segments: Qwen4TemplateSegment[]) {
  push(segments, '<|im_end|>', true);
  push(segments, '\n', false);
}

function supported(message: ChatMessage) {
  return (
    typeof message.content === 'string' &&
    !('toolCalls' in message) &&
    !('tool_calls' in message) &&
    !('reasoning' in message) &&
    !('reasoning_content' in message)
  );
}

export function renderQwen4Conversation(
  messages: readonly ChatMessage[],
): Qwen4TemplateSegment[] {
  const segments: Qwen4TemplateSegment[] = [];

  roleStart(segments, FREE_CHAT_ROLES.SYSTEM);
  push(segments, REASONING_OFF_INSTRUCTION, false);
  roleEnd(segments);

  for (const message of messages) {
    if (!supported(message)) throw new Error(UNSUPPORTED);
    if (
      message.role === FREE_CHAT_ROLES.SYSTEM ||
      message.role === FREE_CHAT_ROLES.USER
    ) {
      roleStart(segments, message.role);
      push(segments, message.content, false);
      roleEnd(segments);
      continue;
    }
    if (message.role !== FREE_CHAT_ROLES.ASSISTANT)
      throw new Error(UNSUPPORTED);
    roleStart(segments, message.role);
    push(segments, '<think>', true);
    push(segments, '</think>', true);
    push(segments, pythonTrim(message.content), false);
    roleEnd(segments);
  }

  push(segments, '<|im_start|>', true);
  push(segments, 'assistant\n', false);
  push(segments, '<think>', true);
  push(segments, '</think>', true);

  const characters = segments.reduce(
    (total, segment) => total + segment.text.length,
    0,
  );
  if (characters > MODEL_LIMITS.maxConversationCharacters)
    throw new Error(UNSUPPORTED);
  return segments;
}
