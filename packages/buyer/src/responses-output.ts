// Writes answers in OpenAI's Responses API shape, as Codex CLI reads them: a response with a message item for
// the text and a function_call item per call. Streamed, the events follow the order Codex parses:
// response.created, the message item's added / part / text deltas / done, each call's item added and done,
// then response.completed with usage. A failure is response.failed. Gyblos fields ride along on the response.
import { randomUUID } from 'node:crypto';

import { UNITS } from '@gyblos/config';
import {
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { FreeExecutionStop } from '@gyblos/protocol/free-execution';

import type { ChatErrorBody } from './chat-api';
import { chatErrorReason } from './chat-error-reason';
import { FREE_BUYER, RESPONSES_CODES } from './constants';
import { contextFull } from './context-full';
import {
  cachedReads,
  executionFields,
  paymentFields,
  type ChatErrorCode,
  type ChatPayment,
  type ChatResult,
  type ChatStreamFormat,
} from './free-sse';
import { slowSellerMessage } from './slow-seller';

const hexId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll('-', '')}`;
const now = () => Math.floor(Date.now() / UNITS.millisecondsPerSecond);

const textPart = (text: string) => ({
  type: 'output_text',
  text,
  annotations: [],
});
const messageItem = (id: string, text: string, status: string) => ({
  type: 'message',
  id,
  status,
  role: 'assistant',
  content: status === 'completed' ? [textPart(text)] : [],
});
const reasoningItem = (id: string, text: string) => ({
  type: 'reasoning',
  id,
  summary: text ? [{ type: 'summary_text', text }] : [],
});
const callItems = (result: ChatResult) =>
  (result.toolCalls ?? []).map((call) => ({
    type: 'function_call',
    id: hexId('fc'),
    status: 'completed',
    call_id: call.id,
    name: call.name,
    arguments: call.arguments,
  }));
// The items of a whole answer: its text as a message (unless a turn only calls tools), then its calls.
function outputItems(messageId: string, result: ChatResult) {
  return [
    ...(result.reasoning ? [reasoningItem(hexId('rs'), result.reasoning)] : []),
    ...(result.text || (!result.reasoning && !result.toolCalls?.length)
      ? [messageItem(messageId, result.text, 'completed')]
      : []),
    ...callItems(result),
  ];
}
function usage({ usage: used, reasoningLevel }: ChatResult) {
  const cached = cachedReads(used);
  const uncounted =
    used.reasoningTokens === undefined &&
    reasoningLevel !== undefined &&
    reasoningLevel !== REASONING_LEVELS.OFF;
  return {
    input_tokens: used.inputTokens,
    ...(cached !== undefined && {
      input_tokens_details: { cached_tokens: cached },
    }),
    output_tokens: used.outputTokens,
    ...(!uncounted && {
      output_tokens_details: { reasoning_tokens: used.reasoningTokens ?? 0 },
    }),
    total_tokens: used.inputTokens + used.outputTokens,
  };
}
const shell = (id: string, model: string, created: number) => ({
  id,
  object: 'response',
  created_at: created,
  model,
  error: null,
  incomplete_details: null,
});

function finished(
  id: string,
  model: string,
  created: number,
  result: ChatResult,
  output: unknown[],
) {
  const cut = result.finishReason === ENGINE_DONE_REASONS.LENGTH;
  return {
    ...shell(id, model, created),
    status: cut ? 'incomplete' : 'completed',
    incomplete_details: cut ? { reason: 'max_output_tokens' } : null,
    output,
    usage: usage(result),
    ...paymentFields(result.payment),
    ...executionFields(result),
  };
}

export function responsesCompletion(model: string, result: ChatResult) {
  return finished(
    hexId('resp'),
    model,
    now(),
    result,
    outputItems(hexId('msg'), result),
  );
}

const stops = (body: ChatErrorBody) => !body.neverSent && !body.repeatable;

// A conversation over this endpoint's size or message count, or one a seller refused as longer than it
// serves before generating anything, is reported with the code Codex reads as a full context, so it
// compacts the history and goes on instead of stopping.
export const responsesError = (body: ChatErrorBody) => ({
  error: {
    message: body.message,
    type: FREE_BUYER.errorType,
    param: body.param,
    code: contextFull(body)
      ? RESPONSES_CODES.contextFull
      : stops(body)
        ? RESPONSES_CODES.stopped
        : body.code,
    ...(stops(body) || contextFull(body)
      ? { [RESPONSES_CODES.field]: body.code }
      : {}),
    ...body.extra,
    ...paymentFields(body.payment),
  },
});

type Emit = (type: string, data: Record<string, unknown>) => string;
type CallItem = ReturnType<typeof callItems>[number];

// One call's events: its item added without arguments, its arguments whole, and the finished item.
const callEvents = (event: Emit, item: CallItem, index: number) =>
  event('response.output_item.added', {
    output_index: index,
    item: { ...item, status: 'in_progress', arguments: '' },
  }) +
  event('response.function_call_arguments.done', {
    item_id: item.id,
    output_index: index,
    arguments: item.arguments,
  }) +
  event('response.output_item.done', { output_index: index, item });

// A failure after the stream began: the prompt may have reached the seller, so it is never retried. Codex
// retries any code it does not know, so the stop is reported with one it shows and does not retry, with a
// readable message; the Gyblos code rides along.
const failed = (
  base: ReturnType<typeof shell>,
  code: ChatErrorCode,
  stop: FreeExecutionStop,
  payment: ChatPayment | undefined,
) => ({
  ...base,
  status: 'failed',
  output: [],
  error: {
    code: RESPONSES_CODES.stopped,
    message:
      slowSellerMessage(stop) ??
      RESPONSES_CODES.stoppedMessage(code, chatErrorReason(code)),
    [RESPONSES_CODES.field]: code,
    ...(stop.reason ? { reason: stop.reason } : {}),
  },
  ...(stop.delivered
    ? { usage: { output_tokens: stop.delivered.outputTokens } }
    : {}),
  ...paymentFields(payment),
});

const ordered =
  (thoughtLast: boolean) =>
  <T, U>(thought: T, message: U) =>
    thoughtLast ? [message, thought] : [thought, message];

function thoughtStream(event: Emit) {
  const id = hexId('rs');
  const at = { item_id: id, output_index: 0, summary_index: 0 };
  const part = (text: string) => ({ type: 'summary_text', text });
  let text = '';
  return {
    get index() {
      return at.output_index;
    },
    items: () => (text ? [reasoningItem(id, text)] : []),
    delta(fragment: string, index: number) {
      if (!text) at.output_index = index;
      const start = text
        ? ''
        : event('response.output_item.added', {
            output_index: index,
            item: reasoningItem(id, ''),
          }) +
          event('response.reasoning_summary_part.added', {
            ...at,
            part: part(''),
          });
      text += fragment;
      return (
        start +
        event('response.reasoning_summary_text.delta', {
          ...at,
          delta: fragment,
        })
      );
    },
    close: () =>
      text
        ? event('response.reasoning_summary_text.done', { ...at, text }) +
          event('response.reasoning_summary_part.done', {
            ...at,
            part: part(text),
          }) +
          event('response.output_item.done', {
            output_index: at.output_index,
            item: reasoningItem(id, text),
          })
        : '',
  };
}

const started = (base: ReturnType<typeof shell>) => ({
  ...base,
  status: 'in_progress',
  output: [],
});

// One stream. The message item opens with the first text, so a turn that only calls tools has no empty
// message; every event carries its sequence number.
export function responsesStream(model: string): ChatStreamFormat {
  const id = hexId('resp');
  const messageId = hexId('msg');
  const created = now();
  let sequence = 0;
  let text = '';
  let opened = false;
  const event: Emit = (type, data) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`;
  const at = { item_id: messageId, output_index: 0, content_index: 0 };
  const thought = thoughtStream(event);
  const closeMessage = () =>
    !opened
      ? ''
      : event('response.output_text.done', { ...at, text }) +
        event('response.content_part.done', { ...at, part: textPart(text) }) +
        event('response.output_item.done', {
          output_index: at.output_index,
          item: messageItem(messageId, text, 'completed'),
        });
  const begun = (type: string) =>
    event(type, { response: started(shell(id, model, created)) });
  return {
    open: () => begun('response.created'),
    waiting: (opened) => (opened ? begun('response.in_progress') : ''),
    delta: (fragment, _first, _digest, thinking) => {
      if (thinking) {
        if (!opened) at.output_index = 1;
        return thought.delta(fragment, opened ? 1 : 0);
      }
      const start = opened
        ? ''
        : event('response.output_item.added', {
            output_index: at.output_index,
            item: messageItem(messageId, '', 'in_progress'),
          }) +
          event('response.content_part.added', {
            ...at,
            part: textPart(''),
          });
      opened = true;
      text += fragment;
      return (
        start + event('response.output_text.delta', { ...at, delta: fragment })
      );
    },
    close: (result) => {
      // Events are numbered as written: the message closes before the calls open.
      const order = ordered(thought.index === 1);
      const message = order(thought.close, closeMessage)
        .map((finish) => finish())
        .join('');
      const first = Number(opened) + thought.items().length;
      const calls = callItems(result);
      const items = calls
        .map((item, offset) => callEvents(event, item, first + offset))
        .join('');
      const written = opened ? [messageItem(messageId, text, 'completed')] : [];
      const output = [...order(thought.items(), written).flat(), ...calls];
      return (
        message +
        items +
        event(
          result.finishReason === ENGINE_DONE_REASONS.LENGTH
            ? 'response.incomplete'
            : 'response.completed',
          { response: finished(id, model, created, result, output) },
        )
      );
    },
    error: (code, stop, payment) =>
      event('response.failed', {
        response: failed(shell(id, model, created), code, stop, payment),
      }),
  };
}
