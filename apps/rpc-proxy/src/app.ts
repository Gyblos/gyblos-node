import { Hono } from 'hono';

import { MAINNET_GENESIS } from '@gyblos/config/network';
import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_LIMITS as LIMIT,
  RPC_PROXY_PATH,
  RPC_PROXY_STATUS as STATUS,
} from '@gyblos/config/rpc-proxy';
import type { BuyerAuthKey } from '@gyblos/protocol/buyer-auth';
import { ipKey } from '@gyblos/runtime/ip-key';
import { errorResponse } from '@gyblos/worker/envelope';
import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

import { authorize, bearerToken } from './access';
import { readBounded } from './bounded-read';
import { allowedCall } from './call-policy';
import { hasDuplicateKey } from './json-keys';

export interface RpcProxyConfig {
  upstreamUrl: string;
  dailyCap: number;
  accountDailyCap: number;
}

export interface BudgetTake {
  day: string;
  amount: number;
  cap: number;
  account: string;
  accountCap: number;
}

export interface BudgetPort {
  take(take: BudgetTake): Promise<boolean>;
}

export interface RpcProxyDeps {
  config: RpcProxyConfig | null;
  keys: readonly BuyerAuthKey[];
  limiters: { ip: RateLimiter | null; node: RateLimiter | null };
  budget: BudgetPort | null;
  upstream: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
}

interface Calls {
  batch: boolean;
  items: { id: unknown; method: string; params: unknown }[];
}

const GENESIS_HASH = 'getGenesisHash';
const CALL_KEYS = new Set(['jsonrpc', 'id', 'method', 'params']);
const DAY_CHARS = 10;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

const dayOf = (nowMs: number) =>
  new Date(nowMs).toISOString().slice(0, DAY_CHARS);

function parseCalls(text: string): Calls | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (hasDuplicateKey(text)) return null;
  const batch = Array.isArray(value);
  const list: unknown[] = Array.isArray(value) ? value : [value];
  if (list.length === 0 || list.length > LIMIT.maxBatch) return null;
  const items: Calls['items'] = [];
  for (const item of list) {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('jsonrpc' in item) ||
      item.jsonrpc !== '2.0' ||
      !('method' in item) ||
      typeof item.method !== 'string' ||
      !Object.keys(item).every((key) => CALL_KEYS.has(key))
    )
      return null;
    items.push({
      id: 'id' in item ? item.id : undefined,
      method: item.method,
      params: 'params' in item ? item.params : undefined,
    });
  }
  return { batch, items };
}

function genesisOf(answer: Uint8Array, id: unknown): string | undefined {
  try {
    const value: unknown = JSON.parse(UTF8.decode(answer));
    if (
      typeof value === 'object' &&
      value !== null &&
      'id' in value &&
      value.id === id &&
      'result' in value &&
      value.result === MAINNET_GENESIS
    )
      return MAINNET_GENESIS;
  } catch {
    return undefined;
  }
  return undefined;
}

async function admits(limiter: RateLimiter, key: string, count: number) {
  for (let slot = 0; slot < count; slot += 1)
    if (!(await allowed(limiter, key))) return false;
  return true;
}

async function admitsAll(
  limiters: { ip: RateLimiter; node: RateLimiter },
  client: string,
  node: string,
  count: number,
) {
  return (
    (await admits(limiters.ip, client, count - 1)) &&
    (await admits(limiters.node, node, count - 1))
  );
}

async function bodyText(
  request: Request,
): Promise<string | typeof STATUS.payloadTooLarge | typeof STATUS.badRequest> {
  if (Number(request.headers.get('content-length') ?? 0) > LIMIT.maxBodyBytes)
    return STATUS.payloadTooLarge;
  try {
    const raw = await readBounded(request.body, LIMIT.maxBodyBytes);
    return raw === undefined ? STATUS.payloadTooLarge : UTF8.decode(raw);
  } catch {
    return STATUS.badRequest;
  }
}

async function forward(
  deps: RpcProxyDeps,
  config: RpcProxyConfig,
  text: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  try {
    const response = await deps.upstream(config.upstreamUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: text,
      redirect: 'manual',
      signal: AbortSignal.timeout(LIMIT.upstreamMs),
    });
    if (response.status !== STATUS.ok) {
      response.body?.cancel().catch(() => {});
      return undefined;
    }
    return await readBounded(response.body, LIMIT.maxResponseBytes);
  } catch {
    return undefined;
  }
}

export function createRpcProxyApp(deps: RpcProxyDeps) {
  const app = new Hono();
  let genesis: string | undefined;
  app.onError((_error, context) =>
    errorResponse(context, CODE.UNAVAILABLE, STATUS.serviceUnavailable),
  );
  app.notFound((context) =>
    errorResponse(context, CODE.NOT_FOUND, STATUS.notFound),
  );
  app.post(RPC_PROXY_PATH, async (context) => {
    const { config, budget } = deps;
    const { ip, node } = deps.limiters;
    if (!config || !budget || !ip || !node)
      return errorResponse(
        context,
        CODE.UNAVAILABLE,
        STATUS.serviceUnavailable,
      );
    const client = ipKey(context.req.header('cf-connecting-ip'));
    if (!(await allowed(ip, client)))
      return errorResponse(context, CODE.RATE_LIMITED, STATUS.tooManyRequests);
    const token = bearerToken(context.req.header('authorization'));
    const buyer =
      token === undefined
        ? undefined
        : await authorize(token, deps.keys, deps.now());
    if (buyer === undefined)
      return errorResponse(context, CODE.UNAUTHORIZED, STATUS.unauthorized);
    if (!(await allowed(node, buyer.buyerNodeId)))
      return errorResponse(context, CODE.RATE_LIMITED, STATUS.tooManyRequests);
    const text = await bodyText(context.req.raw);
    if (typeof text === 'number')
      return errorResponse(context, CODE.INVALID, text);
    const calls = parseCalls(text);
    if (calls === null)
      return errorResponse(context, CODE.INVALID, STATUS.badRequest);
    if (!calls.items.every((call) => allowedCall(call.method, call.params)))
      return errorResponse(context, CODE.METHOD_DENIED, STATUS.forbidden);
    const count = calls.items.length;
    if (!(await admitsAll({ ip, node }, client, buyer.buyerNodeId, count)))
      return errorResponse(context, CODE.RATE_LIMITED, STATUS.tooManyRequests);
    const single = calls.batch ? undefined : calls.items[0];
    if (single?.method === GENESIS_HASH && genesis !== undefined)
      return Response.json({ jsonrpc: '2.0', id: single.id, result: genesis });
    if (
      !(await budget.take({
        day: dayOf(deps.now()),
        amount: count,
        cap: config.dailyCap,
        account: buyer.accountId,
        accountCap: config.accountDailyCap,
      }))
    )
      return errorResponse(
        context,
        CODE.CAP_REACHED,
        STATUS.serviceUnavailable,
      );
    const answer = await forward(deps, config, text);
    if (answer === undefined)
      return errorResponse(
        context,
        CODE.UPSTREAM_UNAVAILABLE,
        STATUS.badGateway,
      );
    if (single?.method === GENESIS_HASH && genesis === undefined)
      genesis = genesisOf(answer, single.id);
    return new Response(answer, {
      status: STATUS.ok,
      headers: { 'content-type': 'application/json' },
    });
  });
  return app;
}
