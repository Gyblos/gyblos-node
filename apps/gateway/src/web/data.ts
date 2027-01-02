import { z } from 'zod/mini';

import { WELCOME_STATUS } from '@gyblos/config/desktop-login';

import {
  CONSENT_HEADER,
  CONSOLE_HEADER,
  CREDIT_EVENT,
  CREDITS,
  DEVICE_URL,
  ERRORS,
  FUNDING,
  HOST,
  JSON_TYPE,
  LIMITS,
  MANAGED_LIMIT_HEADER,
  MANAGED_RATES_HEADER,
  METHODS,
  PATHS,
  PROVIDERS,
  RESULT,
  STATUS,
  WORKSPACE_HEADER,
} from '../constants';
import { limitedText, parseJson, record, reviewedRates } from '../contract';
import { performanceReport } from '../performance';

const string = z.string();
const number = z.number();
const maybe = z.nullable(number);
const provider = z.enum(PROVIDERS);
const micros = z.int().check(z.nonnegative());
const method = z.enum(METHODS);
const topup = z.object({
  id: z.uuidv4(),
  method,
  created: number,
  cents: z.int().check(z.gte(CREDITS.minCents), z.lte(CREDITS.maxCents)),
  credited: z.boolean(),
});
const movement = z.object({
  kind: z.enum(CREDIT_EVENT),
  ref: string,
  amountMicros: micros,
  availableMicros: micros,
  heldMicros: micros,
  created: number,
});
export const creditBalance = z.object({
  methods: z.array(method),
  checks: z.array(method),
  availableMicros: micros,
  heldMicros: micros,
  frozen: z.boolean(),
  cardCents: z.nullable(micros),
  orders: z.array(topup),
  entries: z.array(movement),
});
export const paymentStatus = z.object({ credited: z.boolean() });
export const paymentInstructions = z.unknown();
export type Balance = z.infer<typeof creditBalance>;
export type Topup = z.infer<typeof topup>;
const count = z.int().check(z.nonnegative());
const totals = z.object({
  total: number,
  success: number,
  input: maybe,
  output: maybe,
  metered: number,
  cachedInputTokens: z.optional(z.nullable(count)),
  cacheReportedInputTokens: z.optional(z.nullable(count)),
  cacheReportedRequests: z.optional(count),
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
  managed: z.optional(z.union([z.literal(0), z.literal(1)])),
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
  funding: z.optional(z.nullable(z.enum(FUNDING))),
  id: string,
  keyId: string,
  name: z.nullable(string),
  cachedInputTokens: z.optional(z.nullable(count)),
  costMicros: z.optional(z.nullable(micros)),
  heldMicros: z.optional(z.nullable(micros)),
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
  analytics: z.optional(z.literal(true)),
  performance: z.optional(z.nullable(performanceReport)),
  login: string,
  workspace: string,
  creditsEnabled: z.optional(z.boolean()),
  buyer: z.optional(z.boolean()),
  shared: z.optional(z.boolean()),
  promotions: z.optional(z.boolean()),
  apiOrigin: string,
  now: number,
  limit: number,
  paid: number,
  keys: z.array(credential),
  connections: z.array(connection),
  recent: z.array(entry),
  days: z.array(daily),
  byModel: z.array(byModel),
  byKey: z.array(byKey),
});
export const catalog = z.object({
  data: z.array(
    z.object({
      id: string,
      owned_by: provider,
      funding: z.enum(FUNDING),
      inputMicrosPerMillion: z.optional(micros),
      cachedInputMicrosPerMillion: z.optional(micros),
      outputMicrosPerMillion: z.optional(micros),
      maxChargeMicros: z.optional(micros),
      maxInputTokens: z.optional(z.int().check(z.positive())),
      maxOutputTokens: z.optional(z.int().check(z.positive())),
    }),
  ),
  buyer: z.optional(z.boolean()),
  shared: z.optional(z.boolean()),
  connected: z.boolean(),
  loginRequired: z.boolean(),
});
export const trial = z.object({
  state: z.enum({ ...WELCOME_STATUS, DISABLED: HOST.disabled }),
  models: z.optional(z.array(string)),
  remaining: z.optional(micros),
  expires: z.optional(number),
});
export const newKey = z.object({ id: string, secret: string });
export const device = z.object({
  userCode: string,
  url: z.literal(DEVICE_URL),
  expiresIn: number,
});
export const setup = z.object({
  analytics: z.optional(z.literal(true)),
  multiple: z.boolean(),
  github: z.optional(z.literal(true)),
  device: z.optional(z.boolean()),
  open: z.optional(z.literal(true)),
});
export const github = z.object({ url: string });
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
    [ERRORS.CREDIT]:
      'There are not enough available credits for this request. Check your balance in Credits.',
    [ERRORS.REVIEW]:
      'Payment is under review. Check Activity before sending another request.',
    [ERRORS.LIMIT]:
      'The price changed or exceeds your spending limit. Refresh and review the price.',
    [ERRORS.CARD_LIMIT]:
      'This amount is over the daily card limit for new accounts. Enter a smaller amount, try again in about a day or use another payment method.',
    [ERRORS.DUPLICATE]:
      'This request already exists. Check Activity for the result.',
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
    playground = false,
    welcome = false,
  ) {
    const message =
      welcome && code === ERRORS.CREDIT
        ? 'There is not enough welcome credit for this request. Check your balance and available models in Providers.'
        : playground && code === ERRORS.RATE
          ? 'The model is busy or you reached a request limit. Check your daily allowance before trying again.'
          : playground && code === ERRORS.UNAVAILABLE
            ? 'This model is busy or temporarily unavailable. Check Activity before sending the request again.'
            : Object.entries(messages).find(([key]) => key === code)?.[1];
    super(message ?? 'The request could not be completed. Please try again.');
  }
}
export function errorText(error: unknown) {
  return error instanceof ServiceError
    ? error.message
    : 'Could not reach the gateway. Check your connection and try again.';
}
export function consoleClient(workspace?: string, revision?: string) {
  async function send(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    model?: Catalog['data'][number],
  ) {
    const headers = new Headers({ [CONSOLE_HEADER]: '1' });
    if (workspace) headers.set(WORKSPACE_HEADER, workspace);
    if (
      !workspace &&
      revision &&
      body !== undefined &&
      (path === PATHS.github || path === PATHS.device)
    )
      headers.set(CONSENT_HEADER, revision);
    if (
      model?.funding === FUNDING.CREDITS &&
      model.maxChargeMicros !== undefined
    ) {
      headers.set(MANAGED_LIMIT_HEADER, String(model.maxChargeMicros));
      headers.set(MANAGED_RATES_HEADER, reviewedRates(model));
    }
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
      throw new ServiceError(
        response.status,
        code,
        path === PATHS.play,
        path === PATHS.trial || model?.funding === FUNDING.WELCOME,
      );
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
