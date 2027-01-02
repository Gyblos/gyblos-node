import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  REASONING_LEVELS,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import {
  isToolConversation,
  jsonObjectText,
  parseToolCalls,
  parseToolChoice,
  TOOL_CHOICES,
  TOOL_LIMITS,
  TOOL_ROLE,
  toolName,
  type ToolChatMessage,
} from '@gyblos/protocol/tools';

import { LIMITS } from './constants';
import { invalid, record, selectModel } from './contract';

type Row = Record<string, unknown>;
const { USER, ASSISTANT, SYSTEM } = FREE_CHAT_ROLES;
const fields = new Set([
  'model',
  'input',
  'instructions',
  'max_output_tokens',
  'stream',
  'tool_choice',
  'tools',
  'parallel_tool_calls',
  'reasoning',
  'text',
  'temperature',
  'top_p',
  'store',
  'background',
  'truncation',
  'prompt_cache_key',
  'prompt_cache_options',
  'prompt_cache_retention',
  'safety_identifier',
  'user',
  'metadata',
  'client_metadata',
  'service_tier',
  'stream_options',
  'include',
]);
const efforts = new Set<string>([
  ...Object.values(REASONING_LEVELS),
  'none',
  'minimal',
  'xhigh',
  'max',
]);
const skipped = new Set(['web_search', 'web_search_preview', 'namespace']);
const join = '\n\n';

function only(row: Row, keys: string[]) {
  if (Object.keys(row).some((key) => !keys.includes(key))) invalid();
}
function text(value: unknown) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value) || !value.length) return invalid();
  return value
    .map((part: unknown) => {
      if (!record(part)) return invalid();
      if (part.type === 'input_image')
        return '[image omitted: this model reads text only]';
      if (
        (part.type !== 'input_text' && part.type !== 'output_text') ||
        typeof part.text !== 'string'
      )
        return invalid();
      only(part, ['type', 'text', 'annotations', 'logprobs']);
      return part.text;
    })
    .join(join);
}
function toChat(message: ToolChatMessage) {
  const { role, content } = message;
  if ('toolCalls' in message)
    return {
      role,
      content,
      tool_calls: message.toolCalls.map(({ id, ...fn }) => ({
        id,
        type: 'function',
        function: fn,
      })),
    };
  if (message.role === TOOL_ROLE)
    return { role, content, tool_call_id: message.toolCallId };
  return { role, content };
}
function historyCall(row: Row) {
  only(row, [
    'type',
    'id',
    'status',
    'name',
    'arguments',
    'call_id',
    'namespace',
  ]);
  return {
    id: row.call_id,
    name: row.name,
    arguments: row.arguments === '' ? '{}' : row.arguments,
  };
}
function conversation(input: unknown, instructions: unknown) {
  const rows =
    typeof input === 'string' ? [{ role: USER, content: input }] : input;
  if (!Array.isArray(rows) || !rows.length) return invalid();
  const system = instructions == null ? [] : [text(instructions)];
  const messages: ToolChatMessage[] = [];
  const calls: unknown[] = [];
  const flush = () => {
    if (!calls.length) return;
    const previous = messages.at(-1);
    if (previous && 'toolCalls' in previous) return invalid();
    const content = previous?.role === ASSISTANT ? previous.content : '';
    if (previous?.role === ASSISTANT) messages.pop();
    messages.push({
      role: ASSISTANT,
      content,
      toolCalls: parseToolCalls(calls),
    });
    calls.length = 0;
  };
  for (const row of rows) {
    if (!record(row)) return invalid();
    const type = row.type ?? 'message';
    if (type === 'reasoning' || type === 'web_search_call') continue;
    if (type === 'function_call') {
      calls.push(historyCall(row));
      continue;
    }
    flush();
    if (type === 'function_call_output') {
      only(row, ['type', 'id', 'call_id', 'name', 'output', 'status']);
      if (typeof row.call_id !== 'string') return invalid();
      messages.push({
        role: TOOL_ROLE,
        content: text(row.output),
        toolCallId: row.call_id,
      });
      continue;
    }
    if (type !== 'message') return invalid();
    only(row, ['type', 'role', 'content', 'id', 'status', 'phase']);
    const content = text(row.content);
    const instruction = row.role === SYSTEM || row.role === 'developer';
    if (instruction && !messages.length) {
      system.push(content);
      continue;
    }
    const role = instruction ? USER : row.role;
    if (role !== USER && role !== ASSISTANT) return invalid();
    if (!content) continue;
    const previous = messages.at(-1);
    if (previous?.role === role) {
      if ('toolCalls' in previous) return invalid();
      previous.content += join + content;
    } else messages.push({ role, content });
  }
  flush();
  if (messages[0]?.role === ASSISTANT)
    messages.unshift({ role: USER, content: '[conversation continues]' });
  const leading = system.filter(Boolean).join(join);
  if (leading) messages.unshift({ role: SYSTEM, content: leading });
  if (
    messages.length > FREE_EXECUTION.maxMessages ||
    !isToolConversation(messages)
  )
    return invalid();
  return messages.map(toChat);
}

function description(value: unknown) {
  if (value == null) return;
  if (typeof value !== 'string') return invalid();
  const { read } = new TextEncoder().encodeInto(
    value,
    new Uint8Array(TOOL_LIMITS.descriptionBytes),
  );
  return value.slice(0, read);
}
function schema(row: Row, required: boolean) {
  const name = toolName(row.name);
  if (row.strict != null && typeof row.strict !== 'boolean') return invalid();
  const detail = description(row.description);
  const data = required ? row.schema : row.parameters;
  if (required || data != null) jsonObjectText(JSON.stringify(data));
  return {
    name,
    ...(detail && { description: detail }),
    ...(row.strict != null && { strict: row.strict }),
    ...(data != null && (required ? { schema: data } : { parameters: data })),
  };
}
export function responseTools(chat: Row) {
  const offered = chat.tools ?? [];
  if (!Array.isArray(offered)) return invalid();
  const names = new Set<string>();
  const tools = offered.flatMap((tool: unknown) => {
    if (!record(tool) || typeof tool.type !== 'string') return invalid();
    if (skipped.has(tool.type)) return [];
    if (tool.type !== 'function') return invalid();
    only(tool, ['type', 'name', 'parameters', 'description', 'strict']);
    const fn = schema(tool, false);
    if (names.has(fn.name)) return invalid();
    names.add(fn.name);
    if (names.size > TOOL_LIMITS.maxTools) return invalid();
    return [{ type: tool.type, function: fn }];
  });
  let choice = chat.tool_choice;
  if (record(choice)) {
    only(choice, ['type', 'name']);
    if (choice.type !== 'function') return invalid();
    choice = { name: choice.name };
  }
  const selected = choice == null ? undefined : parseToolChoice(choice);
  if (typeof selected === 'object' && !names.has(selected.name))
    return invalid();
  if (!tools.length && selected === TOOL_CHOICES.REQUIRED) return invalid();
  return { tools, names, selected };
}
function format(value: unknown) {
  if (value == null) return;
  if (!record(value)) return invalid();
  only(value, ['format', 'verbosity']);
  if (value.format == null) return;
  if (!record(value.format)) return invalid();
  const { type } = value.format;
  if (type === REQUEST_OPTIONS.JSON_SCHEMA) {
    only(value.format, ['type', 'name', 'description', 'strict', 'schema']);
    return { type, json_schema: schema(value.format, true) };
  }
  only(value.format, ['type']);
  if (type !== 'text' && type !== REQUEST_OPTIONS.JSON_OBJECT) return invalid();
  return { type };
}
function effort(value: unknown) {
  if (value == null) return;
  if (!record(value)) return invalid();
  only(value, ['effort', 'summary']);
  if (value.summary != null && value.summary !== 'auto') return invalid();
  if (value.effort == null) return;
  if (typeof value.effort !== 'string' || !efforts.has(value.effort))
    return invalid();
  return value.effort;
}
function checkOptions(chat: Row) {
  const n = chat.max_output_tokens;
  if (
    typeof chat.model !== 'string' ||
    Object.entries(chat).some(
      ([key, value]) => value != null && !fields.has(key),
    ) ||
    (n != null &&
      (typeof n !== 'number' ||
        !Number.isSafeInteger(n) ||
        n < 1 ||
        n > LIMITS.tokens)) ||
    (chat.store != null && chat.store !== false) ||
    (chat.background != null && chat.background !== false) ||
    (chat.truncation != null && chat.truncation !== 'disabled') ||
    (chat.stream !== undefined && typeof chat.stream !== 'boolean') ||
    (chat.parallel_tool_calls != null &&
      typeof chat.parallel_tool_calls !== 'boolean')
  )
    return invalid();
  selectModel(chat.model);
  for (const [key, max] of [
    ['temperature', 2],
    ['top_p', 1],
  ] as const) {
    const value = chat[key];
    if (
      value != null &&
      (typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > max)
    )
      return invalid();
  }
}

export function responsesChat(chat: Row): Row {
  checkOptions(chat);
  const { tools, selected } = responseTools(chat);
  const choice =
    typeof selected === 'object'
      ? { type: 'function', function: selected }
      : selected;
  const reasoning = effort(chat.reasoning);
  const output = format(chat.text);
  const {
    model,
    stream,
    parallel_tool_calls,
    temperature,
    top_p,
    max_output_tokens,
  } = chat;
  return {
    model,
    messages: conversation(chat.input, chat.instructions),
    ...(max_output_tokens != null && { max_tokens: max_output_tokens }),
    ...(stream != null && { stream }),
    ...(stream === true && { stream_options: { include_usage: true } }),
    ...(tools.length && { tools, ...(choice && { tool_choice: choice }) }),
    ...(parallel_tool_calls != null && { parallel_tool_calls }),
    ...(reasoning && { reasoning_effort: reasoning }),
    ...(output && { response_format: output }),
    ...(temperature != null && { temperature }),
    ...(top_p != null && { top_p }),
  };
}
