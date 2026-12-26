import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { TOOL_ROLE } from '@gyblos/protocol/tools';

import {
  ERRORS,
  JSON_TYPE,
  LIMITS,
  MANAGED_POLICY,
  SSE,
  STATUS,
  TOKEN_PREFIX,
  type Failure,
} from '../constants';
import {
  limitedText,
  parseJson,
  record,
  safeChat,
  selectModel,
  type Chat,
} from '../contract';
import { uuid } from '../wire';
import { EngineCompletion } from './engine-response';
import { engineBody, engineStream } from './engine-stream';

export interface MerchantEngineSettings {
  endpoint: string;
  model: string;
  upstreamModel: string;
  maxConcurrentRequests: number;
  apiKey?: string;
  timeoutMs?: number;
}
type Transport = (request: Request) => Promise<Response>;

function validate(settings: MerchantEngineSettings) {
  const {
    endpoint,
    model,
    upstreamModel,
    maxConcurrentRequests,
    apiKey,
    timeoutMs = LIMITS.cliTimeout,
  } = settings;
  const url = new URL(endpoint);
  const loopback =
    url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    typeof endpoint !== 'string' ||
    (url.protocol !== 'https:' && !loopback) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/chat/completions') ||
    typeof model !== 'string' ||
    selectModel(model).model !== model ||
    typeof upstreamModel !== 'string' ||
    !upstreamModel.trim() ||
    upstreamModel.length > LIMITS.modelLen ||
    /[\p{Cc}\p{Cf}]/u.test(upstreamModel) ||
    !Number.isSafeInteger(maxConcurrentRequests) ||
    maxConcurrentRequests < 1 ||
    maxConcurrentRequests > MANAGED_POLICY.maxParallel ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > LIMITS.cliTimeout ||
    (apiKey !== undefined &&
      (typeof apiKey !== 'string' ||
        apiKey.length > LIMITS.connectionKeyMax ||
        !/^[!-~]+$/.test(apiKey)))
  )
    throw Error(ERRORS.CONFIG);
  return {
    endpoint: url.href,
    model,
    upstreamModel,
    maxConcurrentRequests,
    apiKey,
    timeoutMs,
  };
}
function configured(settings: MerchantEngineSettings) {
  try {
    return validate(settings);
  } catch {
    throw Error(ERRORS.CONFIG);
  }
}
function refusal(status: number, code: Failure, unsent = false) {
  return Response.json(
    { error: { code, ...(unsent && { [BUYER_API.NEVER_SENT_FIELD]: true }) } },
    { status, headers: { 'x-should-retry': 'false' } },
  );
}
function textTurn(message: unknown) {
  return (
    record(message) &&
    (message.role === FREE_CHAT_ROLES.USER ||
      message.role === FREE_CHAT_ROLES.SYSTEM ||
      message.role === FREE_CHAT_ROLES.ASSISTANT ||
      message.role === TOOL_ROLE ||
      message.role === 'developer') &&
    Object.keys(message).every((field) =>
      [
        'role',
        'name',
        'content',
        'tool_calls',
        'tool_call_id',
        'reasoning',
        'reasoning_content',
      ].includes(field),
    ) &&
    (typeof message.content === 'string' ||
      (message.role === FREE_CHAT_ROLES.ASSISTANT &&
        Array.isArray(message.tool_calls) &&
        message.content == null))
  );
}
function upstream(
  settings: MerchantEngineSettings,
  id: string,
  input: Chat,
  signal: AbortSignal,
) {
  const chat = safeChat(input);
  if (
    !uuid(id) ||
    chat.model !== settings.model ||
    !Number.isSafeInteger(chat.max_tokens ?? chat.max_completion_tokens) ||
    !chat.messages.every(textTurn)
  )
    throw Error(ERRORS.BAD);
  const body = JSON.stringify({
    ...chat,
    model: settings.upstreamModel,
    ...(chat.stream && { stream_options: { include_usage: true } }),
  });
  if (new TextEncoder().encode(body).byteLength > LIMITS.body)
    throw Error(ERRORS.TOO_LARGE);
  const headers = new Headers({
    'content-type': JSON_TYPE,
    'x-request-id': id,
  });
  if (settings.apiKey)
    headers.set('authorization', TOKEN_PREFIX + settings.apiKey);
  const request = new Request(settings.endpoint, {
    method: 'POST',
    headers,
    body,
    signal,
    redirect: 'error',
  });
  return { chat, request };
}
interface Attempt {
  requestId: string;
  request: Request;
  chat: Chat;
  stop: AbortController;
  upstreamModel: string;
  release: () => void;
}
async function deliver(attempt: Attempt, send: Transport): Promise<Response> {
  const { requestId, request, chat, stop, upstreamModel, release } = attempt;
  let bodyOwnsSlot = false;
  try {
    const response = await send(request);
    const mime = response.headers
      .get('content-type')
      ?.split(';')[0]
      ?.trim()
      .toLowerCase();
    if (
      request.signal.aborted ||
      response.status !== STATUS.OK ||
      response.redirected ||
      !response.body ||
      mime !== (chat.stream ? SSE : JSON_TYPE)
    ) {
      await response.body?.cancel().catch(() => {});
      return response.status === STATUS.BUSY
        ? refusal(STATUS.BUSY, ERRORS.PROVIDER_RATE)
        : refusal(STATUS.PROVIDER, ERRORS.PROVIDER);
    }
    const body = engineBody(response.body, request.signal, release);
    bodyOwnsSlot = true;
    const answer = new EngineCompletion(requestId, chat, upstreamModel);
    const headers = { 'x-request-id': requestId, 'cache-control': 'no-store' };
    if (chat.stream) {
      return new Response(engineStream(body, answer, stop, request.signal), {
        headers: { ...headers, 'content-type': SSE },
      });
    }
    const text = await limitedText(new Response(body), LIMITS.answer);
    const payload = answer.frame(parseJson(text));
    return Response.json({ ...payload, ...answer.confirmed() }, { headers });
  } catch {
    stop.abort();
    return refusal(STATUS.PROVIDER, ERRORS.UPSTREAM);
  } finally {
    if (!bodyOwnsSlot) release();
  }
}
async function withinDeadline(run: Promise<Response>, deadline: AbortSignal) {
  let timeout = () => {};
  const limit = new Promise<Response>((resolve) => {
    timeout = () => resolve(refusal(STATUS.TIMEOUT, ERRORS.UPSTREAM));
    if (deadline.aborted) timeout();
    else deadline.addEventListener('abort', timeout, { once: true });
  });
  try {
    return await Promise.race([run, limit]);
  } finally {
    deadline.removeEventListener('abort', timeout);
  }
}
export function createMerchantEngine(
  configuration: MerchantEngineSettings,
  send: Transport = fetch,
) {
  const settings = configured(configuration);
  const active = new Set<string>();
  async function execute(
    requestId: string,
    input: Chat,
    signal: AbortSignal,
  ): Promise<Response> {
    if (signal.aborted) return refusal(STATUS.TIMEOUT, ERRORS.UPSTREAM, true);
    if (active.has(requestId)) return refusal(STATUS.BUSY, ERRORS.RATE);
    if (active.size >= settings.maxConcurrentRequests)
      return refusal(STATUS.BUSY, ERRORS.RATE, true);
    let pending: ReturnType<typeof upstream>;
    const stop = new AbortController();
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(settings.timeoutMs),
    ]);
    try {
      pending = upstream(
        settings,
        requestId,
        input,
        AbortSignal.any([deadline, stop.signal]),
      );
    } catch {
      return refusal(STATUS.BAD, ERRORS.BAD, true);
    }
    active.add(requestId);
    const release = () => {
      active.delete(requestId);
    };
    const attempt = {
      ...pending,
      requestId,
      upstreamModel: settings.upstreamModel,
      release,
      stop,
    };
    return withinDeadline(deliver(attempt, send), deadline);
  }
  return { execute };
}
