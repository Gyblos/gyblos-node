import {
  FREE_EXECUTION,
  REASONING_LEVELS,
  FREE_CHAT_ROLES as ROLE,
} from '@gyblos/protocol/constants';
import {
  checkToolInput,
  isToolConversation,
  jsonObjectText,
  nestsWithin,
  parseToolCalls,
  parseTools,
  TOOL_CHOICES,
  TOOL_LIMITS,
  TOOL_ROLE,
  toolName,
  type ToolCall,
  type ToolChatMessage,
  type ToolChoice,
  type ToolInput,
} from '@gyblos/protocol/tools';

import { LIMITS } from './constants';
import { invalid, parseJson, record } from './contract';

type Row = Record<string, unknown>;
const fields = new Set([
  'model',
  'max_tokens',
  'messages',
  'system',
  'stream',
  'tools',
  'tool_choice',
  'cache_control',
  'metadata',
  'temperature',
  'top_p',
  'top_k',
  'thinking',
  'stop_sequences',
  'service_tier',
  'output_config',
  'output_format',
  'mcp_servers',
  'context_management',
]);
const encoder = new TextEncoder();
const stopLimits = { sequences: 4, bytes: 256 } as const;
const budgetLevels = { low: 1024, medium: 2048 } as const;

function only(row: Row, allowed: readonly string[]) {
  if (Object.keys(row).some((key) => !allowed.includes(key))) invalid();
}

function objectJson(value: unknown) {
  if (!record(value) || !nestsWithin(value, TOOL_LIMITS.jsonLevels))
    return invalid();
  return JSON.stringify(value);
}

function textBlock(part: unknown) {
  if (!record(part) || part.type !== 'text' || typeof part.text !== 'string')
    return invalid();
  only(part, ['type', 'text', 'cache_control', 'citations']);
  return part.text;
}

function text(value: unknown) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return invalid();
  return value.map(textBlock).join('\n\n');
}

function result(part: Row): ToolChatMessage {
  if (
    typeof part.tool_use_id !== 'string' ||
    (part.is_error != null && typeof part.is_error !== 'boolean')
  )
    return invalid();
  const value = text(part.content ?? '');
  return {
    role: TOOL_ROLE,
    toolCallId: part.tool_use_id,
    content: part.is_error ? 'Error: ' + value : value,
  };
}

function turn(entry: unknown, system: string[]): ToolChatMessage[] {
  if (!record(entry)) return invalid();
  only(entry, ['role', 'content']);
  const { role, content } = entry;
  if (role === ROLE.SYSTEM) {
    system.push(text(content));
    return [];
  }
  if (role !== ROLE.USER && role !== ROLE.ASSISTANT) return invalid();
  if (typeof content === 'string') return content ? [{ role, content }] : [];
  if (!Array.isArray(content) || !content.length) return invalid();
  const texts: string[] = [];
  const calls: unknown[] = [];
  const results: ToolChatMessage[] = [];
  for (const part of content) {
    if (!record(part)) return invalid();
    if (
      role === ROLE.ASSISTANT &&
      (part.type === 'thinking' || part.type === 'redacted_thinking')
    )
      continue;
    if (role === ROLE.ASSISTANT && part.type === 'tool_use') {
      calls.push({
        id: part.id,
        name: part.name,
        arguments: objectJson(part.input),
      });
    } else if (role === ROLE.USER && part.type === 'tool_result') {
      results.push(result(part));
    } else texts.push(textBlock(part));
  }
  const body = texts.join('\n\n');
  if (calls.length)
    return [
      { role: ROLE.ASSISTANT, content: body, toolCalls: parseToolCalls(calls) },
    ];
  if (body) results.push({ role, content: body });
  return results;
}

function callOut(call: ToolCall) {
  return {
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: call.arguments },
  };
}

function conversation(input: Row) {
  if (
    !Array.isArray(input.messages) ||
    !input.messages.length ||
    input.messages.length > FREE_EXECUTION.maxMessages
  )
    return invalid();
  const system: string[] = input.system == null ? [] : [text(input.system)];
  const turns: ToolChatMessage[] = [];
  for (const entry of input.messages) {
    for (const item of turn(entry, system)) {
      const prior = turns.at(-1);
      if (prior && prior.role === item.role && item.role !== TOOL_ROLE) {
        if ('toolCalls' in prior) return invalid();
        item.content = [prior.content, item.content]
          .filter(Boolean)
          .join('\n\n');
        turns.pop();
      }
      turns.push(item);
    }
  }
  const instructions = system.filter(Boolean).join('\n\n');
  if (instructions) turns.unshift({ role: ROLE.SYSTEM, content: instructions });
  if (
    turns.length > FREE_EXECUTION.maxMessages ||
    !isToolConversation(turns) ||
    turns.some((turn) => /[\uD800-\uDFFF]/u.test(turn.content))
  )
    return invalid();
  return turns.map((item) => {
    const { role, content } = item;
    if ('toolCalls' in item)
      return {
        role,
        content: content || null,
        tool_calls: item.toolCalls.map(callOut),
      };
    if ('toolCallId' in item)
      return { role, content, tool_call_id: item.toolCallId };
    return { role, content };
  });
}

function choice(value: unknown): ToolChoice | undefined {
  if (value == null) return;
  if (!record(value)) return invalid();
  only(value, ['type', 'name', 'disable_parallel_tool_use']);
  if (
    value.disable_parallel_tool_use != null &&
    typeof value.disable_parallel_tool_use !== 'boolean'
  )
    return invalid();
  if (value.type === 'tool') return { name: toolName(value.name) };
  if (value.name != null) return invalid();
  if (value.type === 'any') return TOOL_CHOICES.REQUIRED;
  if (value.type === TOOL_CHOICES.AUTO || value.type === TOOL_CHOICES.NONE)
    return value.type;
  return invalid();
}

function shortened(value: string) {
  const target = new Uint8Array(TOOL_LIMITS.descriptionBytes);
  const { read } = encoder.encodeInto(value, target);
  return value.slice(0, read);
}

function definition(value: unknown) {
  if (!record(value) || (value.type != null && value.type !== 'custom'))
    return invalid();
  only(value, [
    'type',
    'name',
    'description',
    'input_schema',
    'cache_control',
    'strict',
    'defer_loading',
    'eager_input_streaming',
    'input_examples',
  ]);
  const { description, strict } = value;
  if (
    (description != null && typeof description !== 'string') ||
    (strict != null && typeof strict !== 'boolean')
  )
    return invalid();
  return {
    name: value.name,
    parameters: objectJson(value.input_schema),
    ...(description && { description: shortened(description) }),
  };
}

export function clientTools(input: Row): ToolInput {
  const list: unknown = input.tools ?? [];
  if (!Array.isArray(list) || list.length > TOOL_LIMITS.maxTools)
    return invalid();
  const toolChoice = choice(input.tool_choice);
  if (
    !list.length &&
    (toolChoice === TOOL_CHOICES.AUTO || toolChoice === TOOL_CHOICES.NONE)
  )
    return {};
  const tools = list.length ? parseTools(list.map(definition)) : undefined;
  const result = { tools, toolChoice };
  checkToolInput(result);
  return result;
}

export function oneCall(input: Row) {
  return (
    record(input.tool_choice) &&
    input.tool_choice.disable_parallel_tool_use === true
  );
}

function toolOptions(input: Row) {
  const { tools, toolChoice } = clientTools(input);
  if (!tools) return {};
  const list: unknown[] = Array.isArray(input.tools) ? input.tools : [];
  return {
    tools: tools.map(({ name, description, parameters }, i) => {
      const source = list[i];
      return {
        type: 'function',
        function: {
          name,
          parameters: parseJson(parameters),
          ...(description && { description }),
          ...(record(source) &&
            source.strict != null && { strict: source.strict }),
        },
      };
    }),
    ...(toolChoice && {
      tool_choice:
        typeof toolChoice === 'string'
          ? toolChoice
          : { type: 'function', function: { name: toolChoice.name } },
    }),
    ...(oneCall(input) && { parallel_tool_calls: false }),
  };
}

function effort(thinking: unknown, requested: unknown) {
  if (thinking != null && !record(thinking)) return invalid();
  if (thinking?.type === 'disabled') return REASONING_LEVELS.OFF;
  if (thinking && thinking.type !== 'enabled' && thinking.type !== 'adaptive')
    return invalid();
  if (requested != null) {
    if (requested === 'max' || requested === 'xhigh')
      return REASONING_LEVELS.HIGH;
    if (requested === 'minimal') return REASONING_LEVELS.LOW;
    if (requested === 'none') return REASONING_LEVELS.OFF;
    return (
      Object.values(REASONING_LEVELS).find((level) => level === requested) ??
      invalid()
    );
  }
  if (!thinking) return;
  const budget = thinking.budget_tokens;
  if (budget == null) return REASONING_LEVELS.MEDIUM;
  if (
    typeof budget !== 'number' ||
    !Number.isSafeInteger(budget) ||
    budget <= 0
  )
    return invalid();
  return budget <= budgetLevels.low
    ? REASONING_LEVELS.LOW
    : budget <= budgetLevels.medium
      ? REASONING_LEVELS.MEDIUM
      : REASONING_LEVELS.HIGH;
}

function output(input: Row) {
  const config = input.output_config ?? {};
  if (!record(config)) return invalid();
  only(config, ['effort', 'format']);
  if (config.format != null && input.output_format != null) return invalid();
  const format = config.format ?? input.output_format;
  const reasoning = effort(input.thinking, config.effort);
  const options = reasoning ? { reasoning_effort: reasoning } : {};
  if (format == null) return options;
  if (!record(format) || format.type !== 'json_schema') return invalid();
  only(format, ['type', 'schema']);
  jsonObjectText(objectJson(format.schema));
  return {
    ...options,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'response', schema: format.schema },
    },
  };
}

function stops(value: unknown) {
  if (value == null) return;
  if (
    !Array.isArray(value) ||
    value.length > stopLimits.sequences ||
    value.some(
      (part: unknown) =>
        typeof part !== 'string' ||
        !part ||
        encoder.encode(part).byteLength > stopLimits.bytes,
    )
  )
    return invalid();
  return value.length ? value : undefined;
}

function unit(value: unknown) {
  return (
    value == null || (typeof value === 'number' && value >= 0 && value <= 1)
  );
}

export function messagesChat(input: Row): Row {
  const {
    model,
    max_tokens: max,
    stream,
    temperature,
    top_p,
    mcp_servers: servers,
  } = input;
  if (
    Object.keys(input).some((key) => !fields.has(key)) ||
    typeof model !== 'string' ||
    !model ||
    typeof max !== 'number' ||
    !Number.isSafeInteger(max) ||
    max <= 0 ||
    max > LIMITS.tokens ||
    (stream !== undefined && typeof stream !== 'boolean') ||
    !unit(temperature) ||
    !unit(top_p) ||
    (servers != null && (!Array.isArray(servers) || servers.length))
  )
    return invalid();
  const stop = stops(input.stop_sequences);
  return {
    model,
    max_tokens: max,
    messages: conversation(input),
    ...(stream !== undefined && { stream }),
    ...(temperature != null && { temperature }),
    ...(top_p != null && { top_p }),
    ...(stop && { stop }),
    ...toolOptions(input),
    ...output(input),
  };
}
