import { LIMITS } from './constants';
import { parseJson, record } from './contract';

export interface Counts {
  input: number;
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
    if (this.pending.length > LIMITS.fragment) throw Error('stream_limit');
    const lines = this.pending.split('\n');
    this.pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice('data:'.length).trim();
      if (!data) continue;
      if (data === '[DONE]') {
        this.done = true;
        frames.push('data: [DONE]\n\n');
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
          first.delta.reasoning_content)
      )
        this.visible = true;
    }
    return frames.join('');
  }
}
