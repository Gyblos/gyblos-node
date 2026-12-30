import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { ERRORS, LIMITS, PATHS, RESPONSE_STOP, STATUS } from '../constants';
import { limitedText, parseJson, record, safeChat } from '../contract';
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
