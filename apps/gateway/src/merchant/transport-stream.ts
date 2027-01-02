import {
  ERRORS,
  JSON_TYPE,
  LIMITS,
  SSE,
  STATUS,
  type Failure,
} from '../constants';
import {
  contentType,
  MERCHANT_PATHS,
  type MerchantPath,
} from './transport-constants';

function limitedStream(
  source: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  const reader = source.getReader();
  let remaining: number = LIMITS.answer;
  let ended = false;
  let output: ReadableStreamDefaultController<Uint8Array>;

  function stop(message?: Failure) {
    if (ended) return;
    ended = true;
    signal.removeEventListener('abort', interrupted);
    if (message) output.error(Error(message));
    void reader.cancel().catch(() => {});
  }
  const interrupted = () => stop(ERRORS.UPSTREAM);

  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        signal.addEventListener('abort', interrupted, { once: true });
        if (signal.aborted) interrupted();
      },
      async pull(controller) {
        try {
          const part = await reader.read();
          if (ended) return;
          if (part.done) {
            ended = true;
            signal.removeEventListener('abort', interrupted);
            reader.releaseLock();
            controller.close();
            return;
          }
          remaining -= part.value.byteLength;
          if (remaining < 0) return stop(ERRORS.TOO_LARGE);
          controller.enqueue(part.value);
        } catch {
          interrupted();
        }
      },
      cancel() {
        stop();
      },
    },
    { highWaterMark: 0 },
  );
}

export function boundedReply(
  input: Response,
  path: MerchantPath,
  signal: AbortSignal,
) {
  const type = contentType(input.headers.get('content-type'));
  const sse = path === MERCHANT_PATHS.EXECUTE && input.ok && type === SSE;
  if (
    signal.aborted ||
    !input.body ||
    input.redirected ||
    (!input.ok && input.status < STATUS.BAD) ||
    (type !== JSON_TYPE && !sse) ||
    Number(input.headers.get('content-length')) > LIMITS.answer
  ) {
    void input.body?.cancel().catch(() => {});
    throw Error(ERRORS.UPSTREAM);
  }
  return new Response(limitedStream(input.body, signal), {
    status: input.status,
    headers: {
      'content-type': sse ? SSE : JSON_TYPE,
      'cache-control': 'no-store',
    },
  });
}
