import { AGENT_CHAT } from '@gyblos/protocol/constants';

import { ERRORS, LIMITS } from './constants';
import { parseJson, record } from './contract';

export interface Counts {
  input: number;
  cachedInputTokens?: number;
  output: number;
}
export function usage(value: unknown): Counts | null {
  if (!record(value) || !record(value.usage)) return null;
  const { prompt_tokens: input, completion_tokens: output } = value.usage;
  if (
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    !Number.isSafeInteger(input) ||
    !Number.isSafeInteger(output) ||
    input < 0 ||
    output < 0
  )
    return null;
  const details = value.usage.prompt_tokens_details;
  const cached = record(details) ? details.cached_tokens : undefined;
  if (
    typeof cached === 'number' &&
    Number.isSafeInteger(cached) &&
    cached >= 0 &&
    cached <= input
  )
    return { input, output, cachedInputTokens: cached };
  return { input, output };
}
export class StreamMeter {
  done = false;
  failed = false;
  tokens: Counts | null = null;
  visible = false;
  private pending = '';
  add(
    text: string,
    filter?: (frame: Record<string, unknown>) => Record<string, unknown>,
  ) {
    if (this.done || this.failed) return '';
    const frames: string[] = [];
    this.pending += text;
    const limit = LIMITS.fragment + (filter ? LIMITS.console : 0);
    const lines = this.pending.split('\n');
    if (lines.some((line) => line.length > limit))
      throw Error(ERRORS.TOO_LARGE);
    this.pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice('data:'.length).trim();
      if (!data) continue;
      if (data === AGENT_CHAT.STREAM_DONE) {
        this.done = true;
        frames.push('data: ' + AGENT_CHAT.STREAM_DONE + '\n\n');
        break;
      }
      const frame = parseJson(data);
      if (
        !record(frame) ||
        frame.error ||
        (!Array.isArray(frame.choices) && !usage(frame))
      ) {
        this.failed = true;
        break;
      }
      frames.push(
        'data: ' + JSON.stringify(filter ? filter(frame) : frame) + '\n\n',
      );
      this.tokens = usage(frame) ?? this.tokens;
      const first: unknown = Array.isArray(frame.choices)
        ? frame.choices[0]
        : undefined;
      if (
        record(first) &&
        record(first.delta) &&
        (first.delta.content ||
          first.delta.tool_calls ||
          first.delta.reasoning ||
          first.delta.reasoning_content)
      )
        this.visible = true;
    }
    return frames.join('');
  }
}
