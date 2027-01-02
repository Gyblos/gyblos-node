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
function part(value: unknown) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value))
    return invalid();
  return value;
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
  if (chat.parallel_tool_calls === false && calls.length > 1) return invalid();
  return parseToolCalls(calls).map((call, index) => {
    if (!allowed(chat, call.name)) return invalid();
    return {
      ...(stream && { index }),
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
    };
  });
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
function finishReason(
  value: unknown,
): EngineDoneReason | typeof TOOL_CALLS_DONE | null {
  if (value === undefined || value === null) return null;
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
  private visible = false;
  private id?: string;
  private readonly created = Math.floor(Date.now() / LIMITS.second);
  constructor(
    private readonly requestId: string,
    private readonly chat: Chat,
    private readonly upstream: string,
  ) {}
  private header() {
    return {
      id: COMPLETION_PREFIX + this.requestId,
      object: this.chat.stream ? AGENT_CHAT.CHUNK : 'chat.completion',
      model: this.chat.model,
      created: this.created,
    };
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
    const content = part(chunk.content);
    const reasoning = part(chunk.reasoning_content ?? chunk.reasoning);
    const reason = finishReason(value.finish_reason);
    readCalls(this.calls, chunk.tool_calls, stream);
    this.visible ||= !!(content || reasoning || this.calls.length);
    if (reason) {
      if ((reason === TOOL_CALLS_DONE) !== !!this.calls.length || !this.visible)
        return invalid();
      this.finished = true;
    }
    const result = {
      ...((!stream || chunk.role !== undefined) && {
        role: FREE_CHAT_ROLES.ASSISTANT,
      }),
      ...((!stream || content) && { content: content || null }),
      ...(reasoning && { reasoning_content: reasoning }),
      ...(reason === TOOL_CALLS_DONE && {
        tool_calls: completeCalls(this.chat, this.calls, stream),
      }),
    };
    return { index: 0, [key]: result, finish_reason: reason };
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
      const maximum = this.chat.max_tokens ?? this.chat.max_completion_tokens;
      if (typeof maximum !== 'number') return invalid();
      this.previous = countsFor(value, maximum, this.previous);
      if (this.final && this.previous.output !== this.final.output)
        return invalid();
      if (this.finished) this.final = this.previous;
    }
    return { ...this.header(), choices };
  }
  confirmed() {
    if (!this.finished || !this.final || !this.final.output) return invalid();
    const { input, output, cachedInputTokens } = this.final;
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
