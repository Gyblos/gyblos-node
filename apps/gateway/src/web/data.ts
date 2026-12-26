import { z } from 'zod/mini';

import { WELCOME_STATUS } from '@gyblos/config/desktop-login';

import {
  CONSOLE_HEADER,
  DEVICE_URL,
  ERRORS,
  FUNDING,
  HOST,
  JSON_TYPE,
  LIMITS,
  PROVIDERS,
  RESULT,
  STATUS,
  WORKSPACE_HEADER,
} from '../constants';
import { limitedText, parseJson, record } from '../contract';

const string = z.string();
const number = z.number();
const maybe = z.nullable(number);
const provider = z.enum(PROVIDERS);
const totals = z.object({
  total: number,
  success: number,
  input: maybe,
  output: maybe,
  metered: number,
  latency: maybe,
  ttft: maybe,
});
const daily = z.extend(totals, { day: number });
const byModel = z.extend(totals, { provider, model: string });
const byKey = z.extend(totals, {
  keyId: string,
  name: z.nullable(string),
  tail: z.nullable(string),
});
const credential = z.object({
  id: string,
  name: string,
  created: number,
  daily: number,
  external: number,
  tail: string,
  revoked: maybe,
  used: number,
  lastUsed: maybe,
});
const connection = z.object({
  provider,
  model: string,
  tail: string,
  updated: number,
});
const entry = z.object({
  id: string,
  keyId: string,
  name: z.nullable(string),
  provider,
  model: string,
  status: z.enum(RESULT),
  code: maybe,
  started: number,
  latency: maybe,
  ttft: maybe,
  input: maybe,
  output: maybe,
});
export const overview = z.object({
  login: string,
  workspace: string,
  apiOrigin: string,
  now: number,
  limit: number,
  keys: z.array(credential),
  connections: z.array(connection),
  recent: z.array(entry),
  days: z.array(daily),
  byModel: z.array(byModel),
  byKey: z.array(byKey),
});
export const catalog = z.object({
  data: z.array(
    z.object({ id: string, owned_by: provider, funding: z.enum(FUNDING) }),
  ),
  connected: z.boolean(),
  loginRequired: z.boolean(),
});
export const trial = z.object({
  state: z.enum({ ...WELCOME_STATUS, DISABLED: HOST.disabled }),
  models: z.optional(z.array(string)),
  remaining: z.optional(number),
  expires: z.optional(number),
});
export const newKey = z.object({ id: string, secret: string });
export const device = z.object({
  userCode: string,
  url: z.literal(DEVICE_URL),
  expiresIn: number,
});
export const setup = z.object({ multiple: z.boolean() });
export const ok = z.object({ ok: z.literal(true) });
export const completed = z.union([ok, z.object({ pending: z.literal(true) })]);
export type Summary = z.infer<typeof overview>;
export type Catalog = z.infer<typeof catalog>;
export type Trial = z.infer<typeof trial>;
export type Device = z.infer<typeof device>;
export type Key = z.infer<typeof credential>;
export type Connection = z.infer<typeof connection>;
export type Hit = z.infer<typeof entry>;
export type Day = z.infer<typeof daily>;

const messages: Partial<Record<(typeof ERRORS)[keyof typeof ERRORS], string>> =
  {
    [ERRORS.BAD]: 'Check the request, model name and token limit.',
    [ERRORS.RATE]:
      'A request limit was reached. Check your daily allowance or try again shortly.',
    [ERRORS.SELLER_LIMIT]:
      'This request exceeds the seller’s remaining free tokens. Shorten the conversation, lower max_tokens or wait until the next UTC day.',
    [ERRORS.PROVIDER_RATE]:
      'Your provider limited this request. Check your provider’s usage and rate limits before trying again.',
    [ERRORS.MODEL]:
      'This model is no longer available. Refresh the model list.',
    [ERRORS.DENIED]: 'This account or key does not have access.',
    [ERRORS.EXPIRED]:
      'The code expired or GitHub could not confirm this account. Request a new code.',
    [ERRORS.LOGIN]: 'The buyer session expired. Sign out and sign in again.',
    [ERRORS.PROVIDER]:
      'The provider did not return a usable response. Check your connection, model and provider charges before trying again.',
    [ERRORS.UNAVAILABLE]:
      'The buyer could not finish this request. Check Activity before sending it again.',
    [ERRORS.UPSTREAM]: 'The response stopped before it finished.',
    [ERRORS.TOO_LARGE]:
      'This request is too long. Start a new chat or shorten the message.',
  };
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    code?: unknown,
  ) {
    const message = Object.entries(messages).find(([key]) => key === code)?.[1];
    super(message ?? 'The request could not be completed. Please try again.');
  }
}
export function errorText(error: unknown) {
  return error instanceof ServiceError
    ? error.message
    : 'Could not reach the gateway. Check your connection and try again.';
}
export function consoleClient(workspace?: string) {
  async function send(path: string, body?: unknown, signal?: AbortSignal) {
    const headers = new Headers({ [CONSOLE_HEADER]: '1' });
    if (workspace) headers.set(WORKSPACE_HEADER, workspace);
    if (body !== undefined) headers.set('content-type', JSON_TYPE);
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'same-origin',
    });
    if (!response.ok) {
      const problem = parseJson(await limitedText(response, LIMITS.console));
      const code =
        record(problem) && record(problem.error)
          ? problem.error.code
          : undefined;
      throw new ServiceError(response.status, code);
    }
    return response;
  }
  async function call<Output>(
    path: string,
    shape: { parse: (raw: unknown) => Output },
    body?: unknown,
    signal?: AbortSignal,
  ) {
    const response = await send(path, body, signal);
    return shape.parse(parseJson(await limitedText(response, LIMITS.body)));
  }
  return { send, call };
}
export const { call } = consoleClient();
export function unauthorized(error: unknown) {
  return error instanceof ServiceError && error.status === STATUS.AUTH;
}
