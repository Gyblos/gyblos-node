import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { AGENT_CHAT } from '@gyblos/protocol/constants';

import {
  ERRORS,
  LIMITS,
  PATHS,
  RESPONSE_STOP,
  RESULT,
  SSE_KEEPALIVE,
  STATUS,
  type Outcome,
} from '../constants';
import { invalid, limitedText, parseJson, record, safeChat } from '../contract';
import {
  messagesChat,
  messagesError,
  messagesReply,
  messagesStream,
} from '../messages';
import { responsesChat, responsesReply, responsesStream } from '../responses';
import type { Scope } from './auth';
import { payload, reject } from './http';

const messages = {
  chat: messagesChat,
  reply: messagesReply,
  stream: messagesStream,
};
const responses = {
  chat: responsesChat,
  reply: responsesReply,
  stream: responsesStream,
};
type Frame = Record<string, unknown>;

export interface ClientOutput {
  reply: (value: Frame) => Frame;
  stream?: ReturnType<typeof messagesStream>;
}

export function bufferedStream(
  value: Frame,
  stream: NonNullable<ClientOutput['stream']>,
) {
  if (!Array.isArray(value.choices) || value.choices.length !== 1)
    return invalid();
  const choice: unknown = value.choices[0];
  if (!record(choice) || !record(choice.message)) return invalid();
  const { message, ...other } = choice;
  const delta = { ...message };
  if (Array.isArray(delta.tool_calls))
    delta.tool_calls = delta.tool_calls.map((entry: unknown, index) => {
      if (!record(entry)) return invalid();
      return { ...entry, index };
    });
  const frame = JSON.stringify({
    choices: [{ ...other, delta }],
    usage: value.usage,
  });
  const events = stream.transform(
    new TextEncoder().encode(
      'data: ' + frame + '\n\ndata: ' + AGENT_CHAT.STREAM_DONE + '\n\n',
    ),
  );
  if (stream.failed || !stream.done || !events) return invalid();
  return new TextDecoder().decode(events);
}

function translate(
  path: string,
  body: Frame,
): { raw: Frame; client?: ClientOutput } {
  const adapter =
    path === PATHS.messages
      ? messages
      : path === PATHS.responses
        ? responses
        : undefined;
  if (!adapter) return { raw: body };
  let raw: Frame;
  try {
    raw = adapter.chat(body);
  } catch {
    return reject();
  }
  if (new TextEncoder().encode(JSON.stringify(raw)).byteLength > LIMITS.body)
    return reject(ERRORS.TOO_LARGE, STATUS.SIZE);
  return {
    raw,
    client: {
      reply: (value) => adapter.reply(value, body),
      stream: raw.stream === true ? adapter.stream(body) : undefined,
    },
  };
}

export async function clientInput(context: Scope) {
  const body = await payload(context.req.raw, LIMITS.body);
  const { raw, client } = translate(context.req.path, body);
  return {
    input: safeChat(raw),
    implicitLimit:
      raw.max_tokens === undefined && raw.max_completion_tokens === undefined,
    client,
    signal: AbortSignal.any([
      context.req.raw.signal,
      AbortSignal.timeout(LIMITS.cliTimeout),
    ]),
  };
}

export async function clientFailure(
  path: string,
  response: Response,
  possibleSend = false,
) {
  const { status, headers } = response;
  const stop =
    path === PATHS.responses && possibleSend && status >= STATUS.SERVER;
  if (path !== PATHS.messages && !stop) return response;
  const body = parseJson(await limitedText(response, LIMITS.console));
  const code =
    record(body) && record(body.error) && typeof body.error.code === 'string'
      ? body.error.code
      : ERRORS.FAILED;
  if (stop)
    return Response.json(
      {
        error: {
          type: 'invalid_request_error',
          code: RESPONSE_STOP,
          message: code,
          [BUYER_API.ERROR_CODE_FIELD]: code,
        },
      },
      { status: STATUS.BAD, headers },
    );
  return Response.json(messagesError(status, code), { status, headers });
}

export function streamCancellation(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  settle: (status: Outcome) => Promise<void>,
  caller: Scope,
  keepAlive: boolean,
) {
  const signal = caller.req.raw.signal;
  let timer: ReturnType<typeof setInterval> | undefined;
  let idle = true;
  let output: ReadableStreamDefaultController<Uint8Array>;
  async function cancel() {
    await Promise.all([
      settle(RESULT.CANCELLED),
      reader.cancel().catch(() => {}),
    ]);
  }
  function disconnect() {
    output.error(Error(ERRORS.UPSTREAM));
    const task = cancel();
    try {
      caller.executionCtx.waitUntil(task);
    } catch {
      return task;
    }
  }
  return {
    start(out: ReadableStreamDefaultController<Uint8Array>) {
      output = out;
      if (signal.aborted) return void disconnect();
      signal.addEventListener('abort', disconnect, { once: true });
      if (keepAlive)
        timer = setInterval(() => {
          if (idle && (out.desiredSize ?? 0) > 0)
            out.enqueue(new TextEncoder().encode(SSE_KEEPALIVE));
          idle = true;
        }, LIMITS.second);
    },
    sent() {
      idle = false;
    },
    detach() {
      clearInterval(timer);
      signal.removeEventListener('abort', disconnect);
    },
    cancel,
  };
}
