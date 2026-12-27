import { ROUTES } from '@gyblos/config';
import { isJsonFields } from '@gyblos/core/engine-provider';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { LOAD } from './constants';

export interface LoadAnswer {
  tag: string;
  buyer: number;
  round: number;
  status: number | null;
  error: string | null;
  startedMs: number;
  firstTextMs: number | null;
  endedMs: number;
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  execution: string | null;
  approvedAtomic: string | null;
  cumulativeAtomic: string | null;
}

export interface LoadQuestion {
  url: string;
  authorization: string;
  model: string;
  content: string;
  maxTokens: number;
  tag: string;
  buyer: number;
  round: number;
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : null);
const numberOf = (value: unknown) => (typeof value === 'number' ? value : null);

function errorCode(event: unknown) {
  if (!isJsonFields(event) || !isJsonFields(event.error)) return null;
  return textOf(event.error.code) ?? textOf(event.error.type) ?? 'error';
}

function readEvent(event: unknown, answer: LoadAnswer) {
  answer.error ??= errorCode(event);
  if (!isJsonFields(event)) return;
  const choice: unknown = Array.isArray(event.choices)
    ? event.choices[0]
    : undefined;
  const delta = isJsonFields(choice) ? choice.delta : undefined;
  const text = isJsonFields(delta) ? textOf(delta.content) : null;
  if (text) {
    answer.firstTextMs ??= performance.now();
    answer.text += text;
  }
  if (isJsonFields(event.usage)) {
    answer.inputTokens = numberOf(event.usage.prompt_tokens);
    answer.outputTokens = numberOf(event.usage.completion_tokens);
  }
  answer.execution ??= textOf(event[BUYER_API.EXECUTION_FIELD]);
  const payment = event[BUYER_API.PAYMENT_FIELD];
  if (!isJsonFields(payment) || !isJsonFields(payment.session)) return;
  answer.approvedAtomic = textOf(payment.session.approvedAtomic);
  answer.cumulativeAtomic = textOf(payment.session.cumulativeAtomic);
}

async function readAnswer(response: Response, answer: LoadAnswer) {
  answer.status = response.status;
  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => undefined);
    answer.error = errorCode(body) ?? `HTTP_${response.status}`;
    return;
  }
  const decoder = new TextDecoder();
  let pending = '';
  for await (const part of response.body) {
    pending += decoder.decode(part, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('data: {'))
        readEvent(JSON.parse(line.slice(6)), answer);
  }
}

export async function askStreaming(question: LoadQuestion) {
  const answer: LoadAnswer = {
    tag: question.tag,
    buyer: question.buyer,
    round: question.round,
    status: null,
    error: null,
    startedMs: performance.now(),
    firstTextMs: null,
    endedMs: 0,
    text: '',
    inputTokens: null,
    outputTokens: null,
    execution: null,
    approvedAtomic: null,
    cumulativeAtomic: null,
  };
  try {
    const response = await fetch(question.url + ROUTES.inference, {
      method: 'POST',
      signal: AbortSignal.timeout(LOAD.requestMs),
      headers: {
        authorization: question.authorization,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: question.model,
        messages: [{ role: 'user', content: question.content }],
        max_tokens: question.maxTokens,
        stream: true,
      }),
    });
    await readAnswer(response, answer);
  } catch (error) {
    answer.error ??= error instanceof Error ? error.name : 'failed';
  }
  if (!answer.error && answer.outputTokens === null) answer.error = 'NO_USAGE';
  answer.endedMs = performance.now();
  return answer;
}
