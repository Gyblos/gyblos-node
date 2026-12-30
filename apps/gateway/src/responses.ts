import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  parseToolCalls,
  TOOL_CALLS_DONE,
  TOOL_CHOICES,
  TOOL_LIMITS,
} from '@gyblos/protocol/tools';

import { compatSse } from './compat-sse';
import { ERRORS, LIMITS, RESPONSE_STOP } from './constants';
import { invalid, record } from './contract';
import { responseTools } from './responses-input';
import { usage } from './usage';

export { responsesChat } from './responses-input';

type Row = Record<string, unknown>;
type Event = (type: string, fields: Row) => void;
const id = (prefix: string) =>
  prefix + '_' + crypto.randomUUID().replaceAll('-', '');
const message = 'message';
const thought = 'reasoning';
const added = 'response.output_item.added';
const finished = 'response.output_item.done';
const progress = 'in_progress';
const complete = 'completed';
const incomplete = 'incomplete';
function shell(request: Row) {
  if (typeof request.model !== 'string') return invalid();
  return {
    id: id('resp'),
    object: 'response',
    created_at: Math.floor(Date.now() / LIMITS.second),
    model: request.model,
    error: null,
    incomplete_details: null,
  };
}
function responseUsage(row: Row) {
  const counts = usage(row);
  if (!counts || !record(row.usage)) return invalid();
  const { input, output, cachedInputTokens } = counts;
  const details = row.usage.completion_tokens_details;
  const reasoning = record(details) ? details.reasoning_tokens : undefined;
  const total = input + output;
  if (!Number.isSafeInteger(total)) return invalid();
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cachedInputTokens ?? 0 },
    output_tokens: output,
    output_tokens_details: {
      reasoning_tokens:
        typeof reasoning === 'number' &&
        Number.isSafeInteger(reasoning) &&
        reasoning >= 0 &&
        reasoning <= output
          ? reasoning
          : 0,
    },
    total_tokens: total,
  };
}
function string(value: unknown) {
  if (value == null) return '';
  if (typeof value !== 'string') return invalid();
  return value;
}
function calls(chat: Row) {
  const entries = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();
  function add(raw: unknown) {
    if (raw == null) return;
    if (!Array.isArray(raw) || raw.length > TOOL_LIMITS.maxCallsPerTurn)
      return invalid();
    for (const [offset, value] of raw.entries()) {
      if (!record(value) || (value.type != null && value.type !== 'function'))
        return invalid();
      const index = value.index ?? offset;
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= TOOL_LIMITS.maxCallsPerTurn
      )
        return invalid();
      const item = entries.get(index) ?? { id: '', name: '', arguments: '' };
      const fn = value.function ?? {};
      if (!record(fn)) return invalid();
      item.id += string(value.id);
      item.name += string(fn.name);
      item.arguments += string(fn.arguments);
      if (
        item.id.length > TOOL_LIMITS.idCharacters ||
        item.name.length > TOOL_LIMITS.nameCharacters ||
        item.arguments.length > TOOL_LIMITS.jsonBytes
      )
        return invalid();
      entries.set(index, item);
    }
  }
  function items() {
    if (!entries.size) return [];
    const { names, selected } = responseTools(chat);
    if (
      selected === TOOL_CHOICES.NONE ||
      (chat.parallel_tool_calls === false && entries.size > 1)
    )
      return invalid();
    const list = Array.from({ length: entries.size }, (_, i) => entries.get(i));
    return parseToolCalls(list).map((call) => {
      if (
        !names.has(call.name) ||
        (typeof selected === 'object' && call.name !== selected.name)
      )
        return invalid();
      return {
        type: 'function_call',
        id: id('fc'),
        status: complete,
        call_id: call.id,
        name: call.name,
        arguments: call.arguments,
      };
    });
  }
  return { add, items };
}
function content(reasoning: boolean, output_index: number, event?: Event) {
  const item_id = id(reasoning ? 'rs' : 'msg');
  const index = {
    item_id,
    output_index,
    ...(reasoning ? { summary_index: 0 } : { content_index: 0 }),
  };
  const partEvent = reasoning
    ? 'response.reasoning_summary_part'
    : 'response.content_part';
  const textEvent = reasoning
    ? 'response.reasoning_summary_text'
    : 'response.output_text';
  let text = '';
  const part = () =>
    reasoning
      ? { type: 'summary_text', text }
      : { type: 'output_text', text, annotations: [] };
  const item = (done: boolean) =>
    reasoning
      ? { id: item_id, type: thought, summary: done ? [part()] : [] }
      : {
          id: item_id,
          type: message,
          role: FREE_CHAT_ROLES.ASSISTANT,
          status: done ? complete : progress,
          content: done ? [part()] : [],
        };
  event?.(added, { output_index, item: item(false) });
  event?.(partEvent + '.added', { ...index, part: part() });
  return {
    append(delta: string) {
      text += delta;
      event?.(textEvent + '.delta', { ...index, delta });
    },
    close() {
      const value = item(true);
      event?.(textEvent + '.done', { ...index, text });
      event?.(partEvent + '.done', { ...index, part: part() });
      event?.(finished, { output_index, item: value });
      return value;
    },
  };
}
function emitCall(
  event: Event,
  output_index: number,
  item: { id: string; arguments: string },
) {
  event(added, {
    output_index,
    item: { ...item, status: progress, arguments: '' },
  });
  event('response.function_call_arguments.done', {
    output_index,
    item_id: item.id,
    arguments: item.arguments,
  });
  event(finished, { output_index, item });
}
function answer(chat: Row, event?: Event) {
  const tools = calls(chat);
  const parts = new Map<string, ReturnType<typeof content>>();
  let counts: ReturnType<typeof responseUsage> | null = null;
  let ending: unknown;
  let received = false;
  function append(kind: string, fragment: unknown) {
    const delta = string(fragment);
    if (!delta) return;
    let part = parts.get(kind);
    if (!part) {
      part = content(kind === thought, parts.size, event);
      parts.set(kind, part);
    }
    part.append(delta);
  }
  function accept(value: Row) {
    if (value.error) return invalid();
    if (value.usage != null) counts = responseUsage(value);
    if (
      event &&
      value.usage != null &&
      (value.choices == null ||
        (Array.isArray(value.choices) && !value.choices.length))
    )
      return;
    if (
      !Array.isArray(value.choices) ||
      value.choices.length !== 1 ||
      ending != null
    )
      return invalid();
    const choice: unknown = value.choices[0];
    if (!record(choice) || (choice.index != null && choice.index !== 0))
      return invalid();
    const delta = event ? choice.delta : choice.message;
    if (!record(delta) || delta.refusal || delta.function_call)
      return invalid();
    append(thought, delta.reasoning_content ?? delta.reasoning);
    append(message, delta.content);
    tools.add(delta.tool_calls);
    ending = choice.finish_reason;
    received = true;
  }
  function result() {
    const cut = ending === ENGINE_DONE_REASONS.LENGTH;
    const items = tools.items();
    if (
      !received ||
      (!cut &&
        ending != null &&
        ending !== ENGINE_DONE_REASONS.STOP &&
        ending !== TOOL_CALLS_DONE) ||
      (ending === TOOL_CALLS_DONE && !items.length)
    )
      return invalid();
    if (!parts.size && !items.length)
      parts.set(message, content(false, 0, event));
    const output: Row[] = Array.from(parts.values(), (part) => part.close());
    for (const item of items) {
      if (event) emitCall(event, output.length, item);
      output.push(item);
    }
    return {
      status: cut ? incomplete : complete,
      incomplete_details: cut ? { reason: 'max_output_tokens' } : null,
      output,
      usage: counts,
    };
  }
  return { accept, result };
}
export function responsesReply(input: Row, chat: Row): Row {
  const response = answer(chat);
  response.accept(input);
  return { ...shell(chat), ...response.result() };
}
export function responsesStream(chat: Row) {
  const base = shell(chat);
  let sequence = 0;
  let send: (text: string) => void;
  const event: Event = (type, fields) => {
    const frame = JSON.stringify({
      type,
      sequence_number: sequence,
      ...fields,
    });
    send('event: ' + type + '\ndata: ' + frame + '\n\n');
    sequence++;
  };
  function start(emit: typeof send) {
    send = emit;
    if (!sequence)
      event('response.created', {
        response: { ...base, status: progress, output: [] },
      });
  }
  const response = answer(chat, event);
  return compatSse(
    (frame, emit) => {
      start(emit);
      if (frame) return response.accept(frame);
      const result = response.result();
      event('response.' + result.status, { response: { ...base, ...result } });
    },
    (emit) => {
      start(emit);
      event('response.failed', {
        response: {
          ...base,
          status: 'failed',
          output: [],
          error: {
            code: RESPONSE_STOP,
            message: ERRORS.UPSTREAM,
            [BUYER_API.ERROR_CODE_FIELD]: ERRORS.UPSTREAM,
          },
        },
      });
    },
  );
}
