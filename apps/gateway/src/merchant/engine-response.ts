import {
  AGENT_CHAT,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  PUBLIC_RECORD_LIMITS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  parseToolCalls,
  TOOL_CALLS_DONE,
  TOOL_CHOICES,
  TOOL_LIMITS,
  type ToolCall,
} from '@gyblos/protocol/tools';

import { COMPLETION_PREFIX, ERRORS, LIMITS } from '../constants';
import { record, type Chat } from '../contract';
import { usage, type Counts } from '../usage';

function invalid(): never {
  throw Error(ERRORS.UPSTREAM);
}
const UNPAIRED = /[\uD800-\uDFFF]/gu;
function part(value: unknown, repair = false) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return invalid();
  const text = value.replace(UNPAIRED, '\uFFFD');
  if (text !== value && !repair) return invalid();
  return text;
}
function readCalls(parts: ToolCall[], value: unknown, stream: boolean) {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value) || value.length > TOOL_LIMITS.maxCallsPerTurn)
    return invalid();
  for (let i = 0; i < value.length; i++) {
    const item: unknown = value[i];
    if (!record(item) || (item.type != null && item.type !== 'function'))
      return invalid();
    const index = stream ? item.index : i;
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > parts.length ||
      index >= TOOL_LIMITS.maxCallsPerTurn
    )
      return invalid();
    const entry = (parts[index] ??= { id: '', name: '', arguments: '' });
    const fn = item.function ?? {};
    if (!record(fn)) return invalid();
    entry.id += part(item.id);
    entry.name += part(fn.name);
    entry.arguments += part(fn.arguments);
    if (
      entry.id.length > TOOL_LIMITS.idCharacters ||
      entry.name.length > TOOL_LIMITS.nameCharacters ||
      entry.arguments.length > TOOL_LIMITS.jsonBytes
    )
      return invalid();
  }
}
function allowed(chat: Chat, name: string) {
  const choice = chat.tool_choice;
  if (choice === TOOL_CHOICES.NONE) return false;
  if (
    record(choice) &&
    (!record(choice.function) || choice.function.name !== name)
  )
    return false;
  return (
    Array.isArray(chat.tools) &&
    chat.tools.some(
      (tool: unknown) =>
        record(tool) &&
        tool.type === 'function' &&
        record(tool.function) &&
        tool.function.name === name,
    )
  );
}
function completeCalls(chat: Chat, calls: ToolCall[], stream: boolean) {
  const asked = chat.parallel_tool_calls === false ? calls.slice(0, 1) : calls;
  try {
    return parseToolCalls(asked).map((call, index) => {
      if (!allowed(chat, call.name)) return invalid();
      return {
        ...(stream && { index }),
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      };
    });
  } catch {
    return [];
  }
}
function countsFor(
  value: Record<string, unknown>,
  maximum: number,
  previous?: Counts,
) {
  const next = usage(value, previous);
  if (
    !next ||
    !record(value.usage) ||
    next.input <= 0 ||
    next.input > PUBLIC_RECORD_LIMITS.maxContextTokens ||
    next.output > maximum ||
    (value.usage.total_tokens !== undefined &&
      value.usage.total_tokens !== next.input + next.output) ||
    (previous &&
      (next.input !== previous.input || next.output < previous.output))
  )
    return invalid();
  return next;
}
const PROVIDER_REASONS = {
  FILTER: 'content_filter',
  CONTEXT: 'model_length',
} as const;
type Finish = EngineDoneReason | typeof TOOL_CALLS_DONE | null;
function finishReason(value: unknown): Finish {
  if (value === undefined || value === null) return null;
  if (value === PROVIDER_REASONS.FILTER) return ENGINE_DONE_REASONS.STOP;
  if (value === PROVIDER_REASONS.CONTEXT) return ENGINE_DONE_REASONS.LENGTH;
  if (
    value === ENGINE_DONE_REASONS.STOP ||
    value === ENGINE_DONE_REASONS.LENGTH ||
    value === TOOL_CALLS_DONE
  )
    return value;
  return invalid();
}
export class EngineCompletion {
  private readonly calls: ToolCall[] = [];
  private previous?: Counts;
  private final?: Counts;
  private finished = false;
  private malformed = false;
  private generated = false;
  private id?: string;
  private readonly created = Math.floor(Date.now() / LIMITS.second);
  constructor(
    private readonly requestId: string,
    private readonly chat: Chat,
    private readonly upstream: string,
    private readonly fromEngine = false,
  ) {}
  private limit() {
    const maximum = this.chat.max_tokens ?? this.chat.max_completion_tokens;
    return typeof maximum === 'number' ? maximum : invalid();
  }
  private header() {
    return {
      id: COMPLETION_PREFIX + this.requestId,
      object: this.chat.stream ? AGENT_CHAT.CHUNK : 'chat.completion',
      model: this.chat.model,
      created: this.created,
    };
  }
  private collect(value: unknown, stream: boolean) {
    if (this.malformed) return;
    try {
      readCalls(this.calls, value, stream);
    } catch {
      this.malformed = true;
    }
  }
  private choice(value: unknown) {
    if (
      this.finished ||
      !record(value) ||
      (value.index !== undefined && value.index !== 0)
    )
      return invalid();
    const stream = this.chat.stream === true;
    const key = stream ? 'delta' : 'message';
    const chunk = value[key];
    if (
      !record(chunk) ||
      (chunk.role !== undefined && chunk.role !== FREE_CHAT_ROLES.ASSISTANT)
    )
      return invalid();
    const content = part(chunk.content, this.fromEngine);
    const reasoning = part(
      chunk.reasoning_content ?? chunk.reasoning,
      this.fromEngine,
    );
    const reason = finishReason(value.finish_reason);
    this.collect(chunk.tool_calls, stream);
    this.generated ||=
      !!(content || reasoning) || this.malformed || this.calls.length > 0;
    const calls =
      reason && reason !== ENGINE_DONE_REASONS.LENGTH && !this.malformed
        ? completeCalls(this.chat, this.calls, stream)
        : [];
    this.finished = !!reason;
    const result = {
      ...((!stream || chunk.role !== undefined) && {
        role: FREE_CHAT_ROLES.ASSISTANT,
      }),
      ...((!stream || content) && { content: content || null }),
      ...(reasoning && { reasoning_content: reasoning }),
      ...(calls.length && { tool_calls: calls }),
    };
    const finish: Finish =
      reason === ENGINE_DONE_REASONS.LENGTH
        ? reason
        : calls.length
          ? TOOL_CALLS_DONE
          : reason
            ? ENGINE_DONE_REASONS.STOP
            : null;
    return { index: 0, [key]: result, finish_reason: finish };
  }
  frame(value: unknown) {
    if (
      !record(value) ||
      value.error != null ||
      !Array.isArray(value.choices) ||
      value.choices.length > 1 ||
      (value.model !== undefined && value.model !== this.upstream)
    )
      return invalid();
    if (value.id !== undefined) {
      if (
        typeof value.id !== 'string' ||
        (this.id !== undefined && this.id !== value.id)
      )
        return invalid();
      this.id = value.id;
    }
    const choices = value.choices.length ? [this.choice(value.choices[0])] : [];
    if (!choices.length && (!this.finished || value.usage == null))
      return invalid();
    if (value.usage != null) {
      const maximum = this.fromEngine ? Number.MAX_SAFE_INTEGER : this.limit();
      this.previous = countsFor(value, maximum, this.previous);
      if (this.final && this.previous.output !== this.final.output)
        return invalid();
      if (this.finished) this.final = this.previous;
    }
    return { ...this.header(), choices };
  }
  confirmed() {
    if (!this.finished || !this.final) return invalid();
    const { input, cachedInputTokens } = this.final;
    const output = Math.min(this.final.output, this.limit());
    if (!output && this.generated) return invalid();
    return {
      ...this.header(),
      usage: {
        prompt_tokens: input,
        ...(cachedInputTokens !== undefined && {
          prompt_tokens_details: { cached_tokens: cachedInputTokens },
        }),
        completion_tokens: output,
        total_tokens: input + output,
      },
    };
  }
}
