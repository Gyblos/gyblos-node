// Validates the supported OpenAI-compatible subset: a whole conversation of text turns, tools and tool turns.
// Options clients send by default and that do not change what is asked are accepted and ignored; stop
// sequences are honored by the buyer; options that would change the answer in ways no seller serves
// (structured output, several answers, provider-run plugins) are refused, never silently dropped.
import { REQUEST_OPTIONS } from '@gyblos/protocol/constants';
import type { ModelSelection } from '@gyblos/protocol/control-types';
import { controlInteger } from '@gyblos/protocol/control-validation';
import { hasToolTurns, TOOL_CHOICES } from '@gyblos/protocol/tools';

import { CHAT_FORMATS, refusedField, type ChatFormat } from './chat-fields';
import {
  chatConversation,
  checkInputBytes,
  textOf,
  type ChatTurn,
} from './chat-messages';
import { parseStop } from './chat-stop';
import { openAiCalls, openAiToolChoice, openAiTools } from './chat-tools';
import {
  CHAT_MESSAGE_DETAILS,
  FREE_CHAT_DETAILS,
  FREE_CHAT_FIELD_NAME,
  FREE_CHAT_FIELDS,
  OPENAI_CHAT,
} from './constants';
import { invalidChat } from './free-chat-error';
import { optionInput, type OptionInput } from './option-needs';

export { FreeBuyerError, invalidChat } from './free-chat-error';

export interface FreeChatInput extends OptionInput {
  stream?: true;
  // Honored by the buyer and never sent to a seller (see chat-stop.ts).
  stop?: string[];
}
// The stop field when the request has sequences.
export const stopInput = (value: unknown, field: string) => {
  const stop = parseStop(value, field);
  return stop ? { stop } : {};
};

type Row = Record<string, unknown>;

export function chatObject(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalidChat(null, FREE_CHAT_DETAILS.body);
  return value as Row;
}

export function checkFields(row: Row, format: ChatFormat) {
  for (const [key, value] of Object.entries(row)) {
    if (key.includes('.')) throw invalidChat(null, FREE_CHAT_DETAILS.fields);
    const name = refusedField(key, value, format);
    if (name === undefined) continue;
    if (!name.split('.').every((part) => FREE_CHAT_FIELD_NAME.test(part)))
      throw invalidChat(null, FREE_CHAT_DETAILS.fields);
    throw invalidChat(name, FREE_CHAT_DETAILS.unsupported(name));
  }
}

export function checkModel(row: Row, selection: ModelSelection) {
  if (row.model !== selection.modelId)
    throw invalidChat(
      FREE_CHAT_FIELDS.MODEL,
      FREE_CHAT_DETAILS.model(selection.modelId),
    );
}

export function toolInput(
  tools: FreeChatInput['tools'],
  toolChoice: FreeChatInput['toolChoice'],
  messages: FreeChatInput['messages'],
  allowed: boolean,
  oneCall: boolean,
): Pick<FreeChatInput, 'tools' | 'toolChoice' | 'options'> {
  if (!allowed && (tools || hasToolTurns(messages)))
    throw invalidChat('tools', FREE_CHAT_DETAILS.unsupportedTools);
  if (!tools) {
    if (
      toolChoice === undefined ||
      toolChoice === TOOL_CHOICES.NONE ||
      toolChoice === TOOL_CHOICES.AUTO
    )
      return {};
    throw invalidChat('tool_choice', FREE_CHAT_DETAILS.toolChoice);
  }
  if (
    typeof toolChoice === 'object' &&
    !tools.some((tool) => tool.name === toolChoice.name)
  )
    throw invalidChat('tool_choice', FREE_CHAT_DETAILS.toolChoice);
  checkInputBytes(messages, tools);
  return {
    tools,
    ...(toolChoice ? { toolChoice } : {}),
    ...(oneCall && toolChoice !== TOOL_CHOICES.NONE
      ? { options: { [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]: false } }
      : {}),
  };
}

export function checkStream(row: Row, allowStreaming: boolean) {
  if (
    Object.hasOwn(row, FREE_CHAT_FIELDS.STREAM) &&
    row.stream !== false &&
    !(allowStreaming && row.stream === true)
  )
    throw invalidChat(
      FREE_CHAT_FIELDS.STREAM,
      allowStreaming ? FREE_CHAT_DETAILS.stream : FREE_CHAT_DETAILS.noStream,
    );
  return row.stream === true ? { stream: true as const } : {};
}

// A requested length above this buyer's maximum is served up to the maximum, as a provider serves a model's
// own limit; the answer then ends with finish reason `length`.
export function outputTokens(
  value: unknown,
  field: string,
  maximum: number,
): number {
  if (value === undefined || value === null) return maximum;
  try {
    return Math.min(controlInteger(value, 1), maximum);
  } catch {
    throw invalidChat(field, FREE_CHAT_DETAILS.maxTokens);
  }
}

function requestedTokens(row: Row, maximum: number) {
  const legacy = row[FREE_CHAT_FIELDS.MAX_TOKENS];
  const current = row[FREE_CHAT_FIELDS.MAX_COMPLETION_TOKENS];
  if (legacy != null && current != null && legacy !== current)
    throw invalidChat(
      FREE_CHAT_FIELDS.MAX_COMPLETION_TOKENS,
      FREE_CHAT_DETAILS.bothMaxTokens,
    );
  return current != null
    ? outputTokens(current, FREE_CHAT_FIELDS.MAX_COMPLETION_TOKENS, maximum)
    : outputTokens(legacy, FREE_CHAT_FIELDS.MAX_TOKENS, maximum);
}

function chatMessage(entry: unknown): Row {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry))
    throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
  const message = entry as Row;
  if (message.role === 'function' || message.function_call != null)
    throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.tools);
  if (
    Object.keys(message).some((key) => !OPENAI_CHAT.messageFields.includes(key))
  )
    throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
  return message;
}

function openAiConversation(value: unknown) {
  if (!Array.isArray(value) || value.length === 0)
    throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
  const system: string[] = [];
  const turns: ChatTurn[] = [];
  for (const entry of value) {
    const message = chatMessage(entry);
    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string')
        throw invalidChat(
          FREE_CHAT_FIELDS.MESSAGES,
          CHAT_MESSAGE_DETAILS.toolCalls,
        );
      turns.push({
        role: 'tool',
        text:
          message.content == null
            ? ''
            : textOf(message.content, OPENAI_CHAT.partFields),
        toolCallId: message.tool_call_id,
      });
      continue;
    }
    if (message.role === 'assistant' && message.tool_calls != null) {
      turns.push({
        role: 'assistant',
        text:
          message.content == null
            ? ''
            : textOf(message.content, OPENAI_CHAT.partFields),
        toolCalls: openAiCalls(message.tool_calls),
      });
      continue;
    }
    const role = OPENAI_CHAT.roles[String(message.role)];
    if (!role)
      throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
    const text = textOf(message.content, OPENAI_CHAT.partFields);
    if (role === 'system') system.push(text);
    else turns.push({ role, text });
  }
  return chatConversation(system, turns);
}

export function parseFreeChat(
  value: unknown,
  selection: ModelSelection,
  maximum: number,
  allowStreaming = false,
  allowTools = true,
): FreeChatInput {
  const row = chatObject(value);
  checkFields(row, CHAT_FORMATS.CHAT);
  checkModel(row, selection);
  const stream = checkStream(row, allowStreaming);
  const messages = openAiConversation(row.messages);
  return {
    messages,
    maxTokens: requestedTokens(row, maximum),
    ...toolInput(
      openAiTools(row.tools),
      openAiToolChoice(row.tool_choice),
      messages,
      allowTools,
      row.parallel_tool_calls === false,
    ),
    ...optionInput(row, CHAT_FORMATS.CHAT),
    ...stopInput(row.stop, 'stop'),
    ...stream,
  };
}
