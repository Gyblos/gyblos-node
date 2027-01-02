import { AGENT_CHAT } from '@gyblos/protocol/constants';
import type { ClientMeter } from '@gyblos/sdk-analytics/browser';

import { ERRORS, LIMITS, SSE, STATUS } from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { answerParts, usage, type Counts } from '../usage';
import { ServiceError } from './data';

function interrupted(): never {
  throw new ServiceError(STATUS.PROVIDER, ERRORS.UPSTREAM);
}
function accept(
  frame: unknown,
  append: (delta: string) => void,
  previous?: Counts | null,
) {
  if (!record(frame) || frame.error) return interrupted();
  const choice: unknown = Array.isArray(frame.choices)
    ? frame.choices[0]
    : undefined;
  const part = record(choice) ? (choice.delta ?? choice.message) : undefined;
  if (record(part)) {
    if (typeof part.content === 'string') append(part.content);
    else if (Array.isArray(part.content)) {
      const text = answerParts(part.content)?.text;
      if (text) append(text);
    }
  }
  return usage(frame, previous);
}
export async function readChat(
  response: Response,
  append: (delta: string) => void,
) {
  if (!response.headers.get('content-type')?.startsWith(SSE))
    return accept(
      parseJson(await limitedText(response, LIMITS.answer)),
      append,
    );
  const reader = response.body?.getReader();
  if (!reader) return interrupted();
  const decoder = new TextDecoder();
  let pending = '';
  let counts: Counts | null = null;
  let ended = false;
  try {
    while (true) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = pending.split('\n');
      pending = chunk.done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice('data:'.length).trim();
        if (data === AGENT_CHAT.STREAM_DONE) {
          ended = true;
          continue;
        }
        if (data) counts = accept(parseJson(data), append, counts) ?? counts;
      }
      if (chunk.done) break;
    }
    if (!ended) return interrupted();
    return counts;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function observedChat(
  request: () => Promise<Response>,
  append: (delta: string) => void,
  signal: AbortSignal,
  meter?: ClientMeter,
) {
  const span = meter?.start();
  try {
    const response = await request();
    if (!response.headers.get('content-type')?.startsWith(SSE))
      span?.buffered();
    const counts = await readChat(response, (delta) => {
      append(delta);
      if (delta && !signal.aborted) span?.text();
    });
    if (signal.aborted) span?.cancel();
    else span?.complete();
    return counts;
  } catch (error) {
    if (signal.aborted) span?.cancel();
    else span?.fail();
    throw error;
  }
}
