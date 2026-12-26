import { serverSentData } from '@gyblos/core/engine-http';
import { AGENT_CHAT } from '@gyblos/protocol/constants';

import { ERRORS, LIMITS } from '../constants';
import { parseJson } from '../contract';
import type { EngineCompletion } from './engine-response';

function frame(data: unknown) {
  return 'data: ' + JSON.stringify(data) + '\n\n';
}
export function engineStream(
  body: ReadableStream<Uint8Array>,
  answer: EngineCompletion,
  stop: AbortController,
  signal: AbortSignal,
) {
  const events = serverSentData(body, {
    eventCharacters: LIMITS.fragment,
    streamCharacters: LIMITS.answer,
  });
  let remaining: number = LIMITS.answer;
  const encoder = new TextEncoder();
  function bytes(value: string) {
    const data = encoder.encode(value);
    remaining -= data.byteLength;
    if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
    return data;
  }
  async function cancel() {
    stop.abort();
    await events.return(undefined).catch(() => {});
  }
  return new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        while (true) {
          const event = await events.next();
          if (signal.aborted || event.done) throw Error(ERRORS.UPSTREAM);
          const value = event.value.trim();
          if (value === AGENT_CHAT.STREAM_DONE) {
            const final =
              frame({ ...answer.confirmed(), choices: [] }) +
              'data: ' +
              AGENT_CHAT.STREAM_DONE +
              '\n\n';
            out.enqueue(bytes(final));
            out.close();
            await events.return(undefined).catch(() => {});
            return;
          }
          const next = answer.frame(parseJson(value));
          if (!next.choices.length) continue;
          out.enqueue(bytes(frame(next)));
          return;
        }
      } catch {
        out.error(Error(ERRORS.UPSTREAM));
        await cancel();
      }
    },
    cancel,
  });
}

export function engineBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  release: () => void,
) {
  const reader = body.getReader();
  let remaining: number = LIMITS.answer;
  let closed = false;
  let interrupt = () => {};
  function end() {
    closed = true;
    signal.removeEventListener('abort', interrupt);
  }
  function cancel() {
    if (closed) return;
    end();
    return reader.cancel().then(release, release);
  }
  return new ReadableStream<Uint8Array>(
    {
      start(out) {
        interrupt = () => {
          out.error(Error(ERRORS.UPSTREAM));
          void cancel();
        };
        if (signal.aborted) interrupt();
        else signal.addEventListener('abort', interrupt, { once: true });
      },
      async pull(out) {
        try {
          const next = await reader.read();
          if (closed) return;
          if (next.done) {
            end();
            out.close();
            release();
            return;
          }
          remaining -= next.value.byteLength;
          if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
          out.enqueue(next.value);
        } catch {
          if (!closed) interrupt();
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
}
