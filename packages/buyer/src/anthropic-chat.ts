// The Anthropic Messages format over the same execution: system text apart, user and assistant turns with
// text content, a required max_tokens. Replies and errors take that API's shape so its SDKs and agents read
// them as they read Anthropic's own; Gyblos fields (payment, execution) are added alongside, as on the
// OpenAI route.
import { randomUUID } from 'node:crypto';

import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { ModelSelection } from '@gyblos/protocol/control-types';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { chatErrorReason } from './chat-error-reason';
import { CHAT_FORMATS } from './chat-fields';
import { withJson } from './chat-json';
import { chatConversation, textOf, type ChatTurn } from './chat-messages';
import {
  anthropicBlockTurns,
  anthropicToolChoice,
  anthropicTools,
  anthropicToolUse,
} from './chat-tools';
import {
  ANTHROPIC_CHAT,
  CHAT_MESSAGE_DETAILS,
  FREE_CHAT_DETAILS,
  FREE_CHAT_FIELDS,
  HTTP_ERROR_KINDS,
} from './constants';
import {
  chatObject,
  checkFields,
  checkModel,
  checkStream,
  invalidChat,
  outputTokens,
  stopInput,
  toolInput,
  type FreeChatInput,
} from './free-chat';
import {
  cachedReads,
  executionFields,
  paymentFields,
  type ChatResult,
  type ChatStreamFormat,
} from './free-sse';
import { optionInput } from './option-needs';
import { slowSellerMessage } from './slow-seller';

function system(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  return [textOf(value, ANTHROPIC_CHAT.partFields)];
}

// The turns, and any system text a client sent as a message (Claude Code does for models it does not know).
function turns(value: unknown, system: string[]): ChatTurn[] {
  if (!Array.isArray(value) || value.length === 0)
    throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
  return value.flatMap((entry: unknown): ChatTurn[] => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
    const message = entry as Record<string, unknown>;
    if (
      Object.keys(message).some(
        (key) => !ANTHROPIC_CHAT.messageFields.includes(key),
      )
    )
      throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
    if (message.role === FREE_CHAT_ROLES.SYSTEM) {
      system.push(textOf(message.content, ANTHROPIC_CHAT.partFields));
      return [];
    }
    if (
      message.role !== FREE_CHAT_ROLES.USER &&
      message.role !== FREE_CHAT_ROLES.ASSISTANT
    )
      throw invalidChat(FREE_CHAT_FIELDS.MESSAGES, CHAT_MESSAGE_DETAILS.shape);
    if (Array.isArray(message.content))
      return anthropicBlockTurns(message.role, message.content);
    return [
      {
        role: message.role,
        text: textOf(message.content, ANTHROPIC_CHAT.partFields),
      },
    ];
  });
}

export function parseAnthropicChat(
  value: unknown,
  selection: ModelSelection,
  maximum: number,
  allowStreaming = false,
  allowTools = true,
): FreeChatInput {
  const row = chatObject(value);
  checkFields(row, CHAT_FORMATS.MESSAGES);
  checkModel(row, selection);
  const stream = checkStream(row, allowStreaming);
  if (row.max_tokens === undefined || row.max_tokens === null)
    throw invalidChat(
      FREE_CHAT_FIELDS.MAX_TOKENS,
      FREE_CHAT_DETAILS.anthropicMaxTokens,
    );
  const instructions = system(row.system);
  const conversation = turns(row.messages, instructions);
  const messages = chatConversation(instructions, conversation);
  const input = {
    messages,
    maxTokens: outputTokens(
      row.max_tokens,
      FREE_CHAT_FIELDS.MAX_TOKENS,
      maximum,
    ),
    ...toolInput(
      anthropicTools(row.tools),
      anthropicToolChoice(row.tool_choice),
      messages,
      allowTools,
    ),
  };
  return withJson(
    {
      ...input,
      ...optionInput(row, CHAT_FORMATS.MESSAGES, input),
      ...stopInput(row.stop_sequences, 'stop_sequences'),
      ...stream,
    },
    row,
    CHAT_FORMATS.MESSAGES,
  );
}

export const anthropicStop = (
  reason: ChatResult['finishReason'],
  sequence?: string,
) =>
  sequence !== undefined
    ? 'stop_sequence'
    : reason === ENGINE_DONE_REASONS.LENGTH
      ? 'max_tokens'
      : reason === TOOL_CALLS_DONE
        ? 'tool_use'
        : 'end_turn';
// The answer's content blocks: its text, then a tool_use block per call.
const anthropicContent = (result: ChatResult) => [
  ...(result.reasoning
    ? [{ type: 'thinking', thinking: result.reasoning, signature: '' }]
    : []),
  ...(result.text || (!result.reasoning && !result.toolCalls?.length)
    ? [{ type: 'text', text: result.text }]
    : []),
  ...anthropicToolUse(result.toolCalls ?? []),
];

export const anthropicMessageId = () =>
  `msg_${randomUUID().replaceAll('-', '')}`;

function messageUsage(usage: ChatResult['usage']) {
  const cached = cachedReads(usage);
  return {
    input_tokens: usage.inputTokens - (cached ?? 0),
    ...(cached !== undefined && { cache_read_input_tokens: cached }),
    output_tokens: usage.outputTokens,
  };
}

export function anthropicMessage(model: string, result: ChatResult) {
  return {
    id: anthropicMessageId(),
    type: 'message',
    role: FREE_CHAT_ROLES.ASSISTANT,
    model,
    content: anthropicContent(result),
    stop_reason: anthropicStop(result.finishReason, result.stopSequence),
    stop_sequence: result.stopSequence ?? null,
    usage: messageUsage(result.usage),
    ...paymentFields(result.payment),
    ...executionFields(result),
  };
}

// Anthropic's error kinds by HTTP status; the Gyblos code and reason ride along for diagnosis.
export function anthropicErrorKind(status: number) {
  return HTTP_ERROR_KINDS[status] ?? HTTP_ERROR_KINDS.default;
}

function contentBlocks() {
  let index = -1;
  let thinking = false;
  const end = () =>
    index < 0
      ? ''
      : event('content_block_stop', { type: 'content_block_stop', index });
  const begin = (reasoning: boolean) => {
    const previous = end();
    index++;
    thinking = reasoning;
    return (
      previous +
      event('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: thinking
          ? { type: 'thinking', thinking: '', signature: '' }
          : { type: 'text', text: '' },
      })
    );
  };
  return {
    count: () => index + 1,
    close: () => (index < 0 ? begin(false) : '') + end(),
    delta(text: string, reasoning: boolean) {
      const start = index < 0 || thinking !== reasoning ? begin(reasoning) : '';
      return (
        start +
        event('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: thinking
            ? { type: 'thinking_delta', thinking: text }
            : { type: 'text_delta', text },
        })
      );
    },
  };
}

export function anthropicStream(model: string): ChatStreamFormat {
  const id = anthropicMessageId();
  const blocks = contentBlocks();
  return {
    open: () =>
      event('message_start', {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: FREE_CHAT_ROLES.ASSISTANT,
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      }),
    delta: (text, _first, _digest, reasoning = false) =>
      blocks.delta(text, reasoning),
    close: (result) =>
      blocks.close() +
      toolUseEvents(result, blocks.count()) +
      event('message_delta', {
        type: 'message_delta',
        delta: {
          stop_reason: anthropicStop(result.finishReason, result.stopSequence),
          stop_sequence: result.stopSequence ?? null,
        },
        usage: messageUsage(result.usage),
        ...paymentFields(result.payment),
        ...executionFields(result),
      }) +
      event('message_stop', { type: 'message_stop' }),
    error: (code, stop, payment) =>
      event('error', {
        type: 'error',
        error: {
          type: HTTP_ERROR_KINDS.default,
          message: slowSellerMessage(stop) ?? chatErrorReason(code) ?? code,
          code,
          ...(stop.reason ? { reason: stop.reason } : {}),
          ...(stop.delivered
            ? { usage: { output_tokens: stop.delivered.outputTokens } }
            : {}),
          ...paymentFields(payment),
        },
      }),
  };
}

// Each call as its own tool_use block after the text block: its start, its whole input as one JSON delta,
// and its stop.
const toolUseEvents = (result: ChatResult, first: number) =>
  anthropicToolUse(result.toolCalls ?? [])
    .map((block, offset) => {
      const index = offset + first;
      return (
        event('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { ...block, input: {} },
        }) +
        event('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(block.input),
          },
        }) +
        event('content_block_stop', { type: 'content_block_stop', index })
      );
    })
    .join('');
const event = (name: string, data: unknown) =>
  `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
