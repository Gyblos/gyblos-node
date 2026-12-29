import { FrameFailure } from '@gyblos/core/engine-failures';
import { isJsonFields } from '@gyblos/core/engine-provider';

import { OPENAI_CONTENT_PARTS } from './constants';

function partText(part: unknown): string {
  if (
    !isJsonFields(part) ||
    part.type !== OPENAI_CONTENT_PARTS.TEXT ||
    typeof part.text !== 'string'
  )
    throw new FrameFailure();
  return part.text;
}

export function contentOf(content: unknown): {
  text: unknown;
  thought: string;
} {
  if (!Array.isArray(content)) return { text: content ?? '', thought: '' };
  let text = '';
  let thought = '';
  for (const part of content as unknown[]) {
    if (isJsonFields(part) && part.type === OPENAI_CONTENT_PARTS.THINKING) {
      if (!Array.isArray(part.thinking)) throw new FrameFailure();
      thought += part.thinking.map(partText).join('');
    } else text += partText(part);
  }
  return { text, thought };
}
