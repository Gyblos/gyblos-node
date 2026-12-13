import { FREE_BUYER } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';

export const BUYER_API_VECTOR_TOKEN = 'synthetic-owner-token-for-vector-replay';
export const BUYER_API_VECTOR_SCOPE = {
  network: 'synthetic-local-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
} as const;
export const BUYER_API_VECTOR_POLICY = {
  ...BUYER_API_VECTOR_SCOPE,
  maxAtomic: '1000',
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
} as const;

const RECORDED_HEADERS = [
  'cache-control',
  'content-type',
  'www-authenticate',
  FREE_BUYER.noRetryHeader,
  'retry-after',
  BUYER_API.CANCEL_QUEUED_HEADER,
  BUYER_API.RECONCILE_POOL_HEADER,
  BUYER_API.PAID_PREPARATION_HEADER,
] as const;

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: unknown;
}
export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}
export interface RecordedExchange {
  name: string;
  request: RecordedRequest;
  response: RecordedResponse;
}
export interface BuyerApiVector {
  description: string;
  exchanges: RecordedExchange[];
}

type Live = Record<string, string>;

const PLACEHOLDERS = {
  TOKEN: '<token>',
  POLICY_ID: '<policy-id>',
  KEY_ID: '<key-id>',
  KEY_SECRET: '<key-secret>',
  KEY_HINT: '<key-hint>',
} as const;
const COMPLETION_ID = '<completion-id>';
const CREATED = '<created>';
const CHAT_COMPLETION_ID =
  /^chatcmpl-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fill(text: string, live: Live) {
  return Object.entries(live).reduce(
    (value, [placeholder, replacement]) =>
      value.split(placeholder).join(replacement),
    text,
  );
}

function fillRequest(value: unknown, live: Live): unknown {
  if (typeof value === 'string') return fill(value, live);
  if (Array.isArray(value)) return value.map((item) => fillRequest(item, live));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        fillRequest(item, live),
      ]),
    );
  return value;
}

export function canonicalBody(value: unknown, field?: string): unknown {
  if (Array.isArray(value))
    return value.map((item) => canonicalBody(item, field));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        canonicalBody(item, name),
      ]),
    );
  if (field === 'policyId' && typeof value === 'string')
    return PLACEHOLDERS.POLICY_ID;
  if (field === 'id' && typeof value === 'string') {
    if (CHAT_COMPLETION_ID.test(value)) return COMPLETION_ID;
    return PLACEHOLDERS.KEY_ID;
  }
  if (field === 'secret' && typeof value === 'string')
    return PLACEHOLDERS.KEY_SECRET;
  if (field === 'hint' && typeof value === 'string')
    return PLACEHOLDERS.KEY_HINT;
  if (field === 'created' && typeof value === 'number') return CREATED;
  return value;
}

function canonicalHeaders(headers: Headers) {
  return Object.fromEntries(
    RECORDED_HEADERS.filter((name) => headers.has(name)).map((name) => [
      name,
      headers.get(name) ?? '',
    ]),
  );
}

function harvest(body: unknown, live: Live) {
  if (!body || typeof body !== 'object') return;
  const value = body as Record<string, unknown>;
  if (typeof value.policyId === 'string')
    live[PLACEHOLDERS.POLICY_ID] = value.policyId;
  const created = value.created as Record<string, unknown> | undefined;
  if (
    created &&
    typeof created.id === 'string' &&
    typeof created.secret === 'string'
  ) {
    live[PLACEHOLDERS.KEY_ID] = created.id;
    live[PLACEHOLDERS.KEY_SECRET] = created.secret;
  }
  const row = (value.snapshot as Record<string, unknown> | undefined)?.keys;
  if (Array.isArray(row))
    for (const key of row as Record<string, unknown>[])
      if (typeof key.hint === 'string') live[PLACEHOLDERS.KEY_HINT] = key.hint;
}

export async function startBuyerApiVectorHost() {
  let state: string | undefined;
  const keys = await createBuyerApiKeys({
    scope: BUYER_API_VECTOR_SCOPE,
    files: {
      read: async () => state,
      write: async (text) => {
        state = text;
      },
    },
  });
  const host = await startFreeBuyerHttp(
    async () => ({
      text: 'Synthetic vector answer',
      usage: { inputTokens: 3, outputTokens: 2 },
      finishReason: ENGINE_DONE_REASONS.STOP,
    }),
    {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: null,
      },
      maxTokens: 128,
    },
    {
      port: 0,
      token: BUYER_API_VECTOR_TOKEN,
      apiKeys: keys,
      desktopPolicy: BUYER_API_VECTOR_POLICY,
      preparePaidChat: async () => {},
      reconcilePool: async () => {},
      inspectChannel: async () => ({
        blocker: null,
        channelRemainingAtomic: null,
      }),
    },
  );
  return { host, keys };
}

export async function fetchVectorExchange(
  url: string,
  exchange: RecordedExchange,
  live: Live,
) {
  if (
    !exchange.request.path.startsWith('/') ||
    exchange.request.path.startsWith('//')
  )
    throw new Error('Vector request paths stay on the loopback buyer');
  const headers = Object.fromEntries(
    Object.entries(exchange.request.headers).map(([name, value]) => [
      name,
      fill(value, live),
    ]),
  );
  const response = await fetch(new URL(exchange.request.path, url), {
    method: exchange.request.method,
    headers,
    redirect: 'error',
    ...(exchange.request.body === undefined
      ? {}
      : { body: JSON.stringify(fillRequest(exchange.request.body, live)) }),
  });
  const text = await response.text();
  const body: unknown = text ? JSON.parse(text) : null;
  harvest(body, live);
  return {
    frame: {
      status: response.status,
      headers: canonicalHeaders(response.headers),
      body: canonicalBody(body),
    },
    body,
  };
}

export async function sendVectorExchange(
  url: string,
  exchange: RecordedExchange,
  live: Live,
) {
  return (await fetchVectorExchange(url, exchange, live)).frame;
}

export function vectorLiveState() {
  return { [PLACEHOLDERS.TOKEN]: BUYER_API_VECTOR_TOKEN };
}

export function secretLeaks(body: unknown, field?: string): string[] {
  if (Array.isArray(body))
    return body.flatMap((item) => secretLeaks(item, field));
  if (!body || typeof body !== 'object') return [];
  return Object.entries(body).flatMap(([name, item]) =>
    name === 'secret' && field !== 'created'
      ? [field ? `${field}.${name}` : name]
      : secretLeaks(item, name === 'created' ? 'created' : field),
  );
}
