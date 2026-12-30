import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  checkToolCalls,
  parseToolCalls,
  TOOL_CALLS_DONE,
  TOOL_LIMITS,
  type ToolCall,
} from '@gyblos/protocol/tools';

import { STATUS } from './constants';
import { invalid, parseJson, record } from './contract';
import { clientTools, oneCall } from './messages-input';
import { usage, type Counts } from './usage';

type Row = Record<string, unknown>;
const kinds: ReadonlyMap<number, string> = new Map([
  [STATUS.BAD, 'invalid_request_error'],
  [STATUS.AUTH, 'authentication_error'],
  [STATUS.FORBIDDEN, 'permission_error'],
  [STATUS.MISSING, 'not_found_error'],
  [STATUS.SIZE, 'request_too_large'],
  [STATUS.BUSY, 'rate_limit_error'],
  [STATUS.TIMEOUT, 'timeout_error'],
]);

export function messagesError(status: number, code: string) {
  const type = kinds.get(status) ?? 'api_error';
  return { type: 'error', error: { type, message: code } };
}

export function header(chat: Row) {
  if (typeof chat.model !== 'string') return invalid();
  return {
    id: 'msg_' + crypto.randomUUID().replaceAll('-', ''),
    type: 'message',
    role: FREE_CHAT_ROLES.ASSISTANT,
    model: chat.model,
  };
}

export function messageUsage(tokens: Counts | null) {
  const read = tokens?.cachedInputTokens;
  return {
    input_tokens: (tokens?.input ?? 0) - (read ?? 0),
    ...(read !== undefined && { cache_read_input_tokens: read }),
    output_tokens: tokens?.output ?? 0,
  };
}

function part(value: unknown) {
  if (value == null) return '';
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value))
    return invalid();
  return value;
}

export function messageText(chat: Row, row: Row) {
  if (row.role !== undefined && row.role !== FREE_CHAT_ROLES.ASSISTANT)
    return invalid();
  const hide = record(chat.thinking) && chat.thinking.display === 'omitted';
  return {
    thinking: hide ? '' : part(row.reasoning_content ?? row.reasoning),
    text: part(row.content),
  };
}

export function collectCalls(
  calls: ToolCall[],
  value: unknown,
  stream: boolean,
) {
  if (value == null) return;
  if (!Array.isArray(value) || value.length > TOOL_LIMITS.maxCallsPerTurn)
    return invalid();
  for (const [at, item] of value.entries()) {
    if (!record(item) || (item.type != null && item.type !== 'function'))
      return invalid();
    const fn = item.function ?? {};
    const index = stream ? item.index : at;
    if (
      !record(fn) ||
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > calls.length ||
      index >= TOOL_LIMITS.maxCallsPerTurn
    )
      return invalid();
    const call = (calls[index] ??= { id: '', name: '', arguments: '' });
    call.id += part(item.id);
    call.name += part(fn.name);
    call.arguments += part(fn.arguments);
    if (
      call.id.length > TOOL_LIMITS.idCharacters ||
      call.name.length > TOOL_LIMITS.nameCharacters ||
      call.arguments.length > TOOL_LIMITS.jsonBytes
    )
      return invalid();
  }
}

export function toolBlocks(chat: Row, calls: ToolCall[]) {
  if (!calls.length) return [];
  const parsed = parseToolCalls(calls);
  checkToolCalls(clientTools(chat), parsed);
  if (oneCall(chat) && parsed.length > 1) return invalid();
  return parsed.map((call) => ({
    type: 'tool_use',
    id: call.id,
    name: call.name,
    input: parseJson(call.arguments),
  }));
}

export function terminal(chat: Row, choice: Row, calls: ToolCall[]) {
  const reason = choice.finish_reason;
  if (reason === TOOL_CALLS_DONE && calls.length)
    return { stop_reason: 'tool_use', stop_sequence: null };
  if (calls.length) return invalid();
  if (reason === ENGINE_DONE_REASONS.LENGTH)
    return { stop_reason: 'max_tokens', stop_sequence: null };
  if (reason !== ENGINE_DONE_REASONS.STOP) return invalid();
  if (choice.stop_sequence != null) {
    const stops: unknown = chat.stop_sequences;
    if (
      typeof choice.stop_sequence !== 'string' ||
      !Array.isArray(stops) ||
      !stops.includes(choice.stop_sequence)
    )
      return invalid();
    return {
      stop_reason: 'stop_sequence',
      stop_sequence: choice.stop_sequence,
    };
  }
  return { stop_reason: 'end_turn', stop_sequence: null };
}

export function onlyChoice(input: Row) {
  if (!Array.isArray(input.choices) || input.choices.length !== 1)
    return invalid();
  const choice: unknown = input.choices[0];
  if (!record(choice) || (choice.index != null && choice.index !== 0))
    return invalid();
  return choice;
}

export function messagesReply(input: Row, chat: Row) {
  const choice = onlyChoice(input);
  if (input.error || !record(choice.message)) return invalid();
  const { text, thinking } = messageText(chat, choice.message);
  const calls: ToolCall[] = [];
  collectCalls(calls, choice.message.tool_calls, false);
  return {
    ...header(chat),
    content: [
      ...(thinking ? [{ type: 'thinking', thinking, signature: '' }] : []),
      ...(text || (!thinking && !calls.length) ? [{ type: 'text', text }] : []),
      ...toolBlocks(chat, calls),
    ],
    ...terminal(chat, choice, calls),
    usage: messageUsage(usage(input)),
  };
}
