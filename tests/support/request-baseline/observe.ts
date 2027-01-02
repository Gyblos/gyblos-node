import { FREE_BUYER } from '@gyblos/buyer/constants';
import { isJsonFields, type JsonFields } from '@gyblos/core/engine-provider';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { ANSWER_OUTCOMES, type AnswerOutcome } from './constants';

export interface ObservedAnswer {
  outcome: AnswerOutcome;
  status: number | null;
  sentMs: number;
  firstEventMs: number | null;
  firstReasoningMs: number | null;
  firstToolMs: number | null;
  firstTextMs: number | null;
  lastTextMs: number | null;
  finishMs: number | null;
  usageMs: number | null;
  endMs: number;
  characters: number;
  inputTokens: number | null;
  outputTokens: number | null;
  execution: string | null;
  approvedAtomic: string | null;
  cumulativeAtomic: string | null;
}

interface StreamState {
  done: boolean;
  failed: boolean;
}

const textOf = (value: unknown) =>
  typeof value === 'string' && value !== '' ? value : null;
const countOf = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

function readDelta(delta: JsonFields, answer: ObservedAnswer, at: number) {
  const text = textOf(delta.content);
  if (text !== null) {
    answer.firstTextMs ??= at;
    answer.lastTextMs = at;
    answer.characters += text.length;
  }
  if (textOf(delta.reasoning_content) ?? textOf(delta.reasoning))
    answer.firstReasoningMs ??= at;
  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0)
    answer.firstToolMs ??= at;
}

function readPayment(event: JsonFields, answer: ObservedAnswer) {
  answer.execution ??= textOf(event[BUYER_API.EXECUTION_FIELD]);
  const payment = event[BUYER_API.PAYMENT_FIELD];
  if (!isJsonFields(payment) || !isJsonFields(payment.session)) return;
  answer.approvedAtomic = textOf(payment.session.approvedAtomic);
  answer.cumulativeAtomic = textOf(payment.session.cumulativeAtomic);
}

function readEvent(data: string, answer: ObservedAnswer, state: StreamState) {
  const at = performance.now();
  if (data === FREE_BUYER.streamDone) {
    state.done = true;
    return;
  }
  const event: unknown = JSON.parse(data);
  if (!isJsonFields(event) || event.error !== undefined) {
    state.failed = true;
    return;
  }
  answer.firstEventMs ??= at;
  const choice: unknown = Array.isArray(event.choices)
    ? event.choices[0]
    : undefined;
  if (isJsonFields(choice)) {
    if (isJsonFields(choice.delta)) readDelta(choice.delta, answer, at);
    if (textOf(choice.finish_reason) !== null) answer.finishMs ??= at;
  }
  if (isJsonFields(event.usage)) {
    answer.usageMs ??= at;
    answer.inputTokens = countOf(event.usage.prompt_tokens);
    answer.outputTokens = countOf(event.usage.completion_tokens);
  }
  readPayment(event, answer);
}

async function readStream(
  body: ReadableStream<Uint8Array>,
  answer: ObservedAnswer,
  state: StreamState,
) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const part of body) {
    pending += decoder.decode(part, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('data: '))
        readEvent(line.slice(6).trim(), answer, state);
  }
}

function endedAs(answer: ObservedAnswer, state: StreamState): AnswerOutcome {
  if (state.failed) return ANSWER_OUTCOMES.ERROR;
  if (!state.done || answer.finishMs === null) return ANSWER_OUTCOMES.TRUNCATED;
  if (answer.outputTokens === null) return ANSWER_OUTCOMES.MISSING_USAGE;
  if (answer.firstTextMs !== null) return ANSWER_OUTCOMES.COMPLETE;
  return answer.firstToolMs === null
    ? ANSWER_OUTCOMES.NO_TEXT
    : ANSWER_OUTCOMES.TOOL_ONLY;
}

export async function observeAnswer(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<ObservedAnswer> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const state: StreamState = { done: false, failed: false };
  const answer: ObservedAnswer = {
    outcome: ANSWER_OUTCOMES.ERROR,
    status: null,
    sentMs: performance.now(),
    firstEventMs: null,
    firstReasoningMs: null,
    firstToolMs: null,
    firstTextMs: null,
    lastTextMs: null,
    finishMs: null,
    usageMs: null,
    endMs: 0,
    characters: 0,
    inputTokens: null,
    outputTokens: null,
    execution: null,
    approvedAtomic: null,
    cumulativeAtomic: null,
  };
  try {
    const response = await fetch(url, {
      ...init,
      signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
    });
    answer.status = response.status;
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      answer.outcome = ANSWER_OUTCOMES.REFUSED;
    } else {
      await readStream(response.body, answer, state);
      answer.outcome = endedAs(answer, state);
    }
  } catch (error) {
    if (cancel?.aborted) answer.outcome = ANSWER_OUTCOMES.CANCELLED;
    else if (timeout.aborted) answer.outcome = ANSWER_OUTCOMES.TIMED_OUT;
    else if (answer.firstEventMs !== null && !(error instanceof SyntaxError))
      answer.outcome = ANSWER_OUTCOMES.TRUNCATED;
  }
  answer.endMs = performance.now();
  return answer;
}
