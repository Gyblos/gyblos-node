import { OPENAI_CONTENT_PARTS } from '@gyblos/engine-openai/constants';
import { AGENT_CHAT } from '@gyblos/protocol/constants';

import { ERRORS, LIMITS, OBSERVATION } from './constants';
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
  constructor(private readonly clock?: OutputClock) {}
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
      this.clock?.observe(frame);
      const next = usage(frame);
      if (next) {
        const details = record(frame.usage)
          ? frame.usage.prompt_tokens_details
          : undefined;
        const same =
          this.tokens?.input === next.input &&
          this.tokens.output === next.output;
        if (
          filter ||
          !same ||
          details !== undefined ||
          this.tokens?.cachedInputTokens === undefined
        )
          this.tokens = next;
      }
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

function nonempty(value: unknown) {
  return typeof value === 'string' && value.length > 0;
}
function partText(value: unknown) {
  if (
    record(value) &&
    value.type === OPENAI_CONTENT_PARTS.TEXT &&
    typeof value.text === 'string'
  )
    return value.text;
}
export function answerParts(parts: readonly unknown[]) {
  let text = '';
  let reasoning = false;
  for (const part of parts) {
    if (record(part) && part.type === OPENAI_CONTENT_PARTS.THINKING) {
      if (!Array.isArray(part.thinking)) return;
      for (const detail of part.thinking) {
        const content = partText(detail);
        if (content === undefined) return;
        if (content) reasoning = true;
      }
    } else {
      const content = partText(part);
      if (content === undefined) return;
      text += content;
    }
  }
  return { text, reasoning };
}
function toolDelta(value: unknown) {
  if (!record(value)) return false;
  if (nonempty(value.id)) return true;
  const fn = value.function;
  return record(fn) && (nonempty(fn.name) || nonempty(fn.arguments));
}
function subset(value: unknown, limit: number) {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= limit
    ? value
    : null;
}
export class OutputClock {
  private first: number | null = null;
  private text: number | null = null;
  private last: number | null = null;
  private reasoning: number | null = null;
  private tool: number | null = null;
  private reasoningTokens: number | null = null;
  private multiple = false;
  private mixedUsage = false;
  private unreliable = false;
  constructor(private readonly elapsed: () => number | null) {}
  observe(frame: Record<string, unknown>) {
    const counts = usage(frame);
    if (counts && record(frame.usage)) {
      const completion = frame.usage.completion_tokens_details;
      this.reasoningTokens = record(completion)
        ? subset(completion.reasoning_tokens, counts.output)
        : null;
      this.mixedUsage ||=
        completion !== undefined &&
        (!record(completion) ||
          (completion.reasoning_tokens !== undefined &&
            this.reasoningTokens !== 0));
    }
    if (!Array.isArray(frame.choices)) return;
    if (frame.choices.length > 1) this.multiple = true;
    for (const choice of frame.choices) {
      if (!record(choice) || !record(choice.delta)) continue;
      if (choice.index !== undefined && choice.index !== 0)
        this.multiple = true;
      const delta = choice.delta;
      const parts = Array.isArray(delta.content)
        ? answerParts(delta.content)
        : undefined;
      const text = nonempty(parts?.text ?? delta.content);
      const reasoning =
        parts?.reasoning ||
        nonempty(delta.reasoning) ||
        nonempty(delta.reasoning_content);
      const tool =
        Array.isArray(delta.tool_calls) && delta.tool_calls.some(toolDelta);
      if (!text && !reasoning && !tool) continue;
      const time = this.elapsed();
      if (time === null || time < (this.last ?? this.first ?? 0))
        this.unreliable = true;
      this.first ??= time;
      if (text) {
        this.text ??= time;
        this.last = time;
      }
      if (reasoning) this.reasoning ??= time;
      if (tool) this.tool ??= time;
    }
  }
  values(tokens: Counts | null) {
    const { first, text, reasoning, tool, last, reasoningTokens } = this;
    const cached = tokens?.cachedInputTokens ?? null;
    const measurable =
      tokens &&
      tokens.output > 1 &&
      text !== null &&
      last !== null &&
      last > text &&
      reasoning === null &&
      tool === null &&
      !this.multiple &&
      !this.mixedUsage &&
      !this.unreliable;
    const tps = measurable
      ? ((tokens.output - 1) * OBSERVATION.scale) / (last - text)
      : null;
    if (this.unreliable)
      return {
        first: null,
        text: null,
        reasoning: null,
        tool: null,
        tps: null,
        cached,
        reasoningTokens,
      };
    return { first, text, reasoning, tool, tps, cached, reasoningTokens };
  }
}
