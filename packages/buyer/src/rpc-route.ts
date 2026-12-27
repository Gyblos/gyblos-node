import { MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import {
  RPC_PROXY_LIMITS,
  RPC_PROXY_SEND,
  RPC_PROXY_STATUS,
  RPC_PROXY_URL,
} from '@gyblos/config/rpc-proxy';
import type { RpcFetch } from '@gyblos/node/request-timing';
import { BUYER_TRANSACTION_READ } from '@gyblos/payments-upto';
import {
  BUYER_AUTH_ROUTES as ROUTES,
  verifyBuyerRpcAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { publicObject } from '@gyblos/protocol/public-validation';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { sessionRequest, type SessionRequest } from './profile-login';
import { buyerProfile } from './profile-session';
import {
  proxyBreaker,
  requestRefused,
  type SettleAttempt,
} from './rpc-proxy-breaker';
import {
  BUYER_RPC_PROXY_ATTEMPT,
  BUYER_RPC_ROUTE_DIAGNOSTICS as DIAG,
} from './rpc-route-constants';

export interface RpcTokens {
  token: () => string | undefined;
  drop: (token: string) => void;
}
type Values<T> = T[keyof T];
export type RouteReport = (failure: {
  phase: Values<typeof DIAG.phases>;
  code: Values<typeof DIAG.codes>;
}) => void;

const RENEW_MS = 60_000;
const RETRY_MS = 10_000;

export function rpcTokenSource(options: {
  session: () => Promise<
    { refreshToken: string; refreshExpiresAt: number } | undefined
  >;
  request: SessionRequest;
  nodeId: string;
  keys: readonly BuyerAuthKey[];
  now?: () => number;
  report?: RouteReport;
}): RpcTokens {
  const now = options.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | undefined;
  let pending = false;
  let retryAt = 0;
  async function issue() {
    const session = await options.session();
    if (!session || session.refreshExpiresAt <= now()) return undefined;
    const answer = publicObject(
      await options.request(ROUTES.RPC, {
        refreshToken: session.refreshToken,
      }),
      ['rpcToken', 'expiresAt'],
    );
    const verified = await verifyBuyerRpcAccess(
      answer.rpcToken,
      options.keys,
      now(),
    );
    if (
      typeof answer.rpcToken !== 'string' ||
      verified?.buyerNodeId !== options.nodeId ||
      verified.expiresAt !== answer.expiresAt
    )
      throw new Error('Invalid RPC token.');
    return { token: answer.rpcToken, expiresAt: verified.expiresAt };
  }
  function backOff() {
    retryAt = now() + RETRY_MS;
  }
  function renew() {
    if (pending || now() < retryAt) return;
    pending = true;
    void issue().then(
      (fresh) => {
        pending = false;
        if (fresh) cached = fresh;
        else backOff();
      },
      () => {
        pending = false;
        backOff();
        options.report?.({
          phase: DIAG.phases.TOKEN,
          code: DIAG.codes.TOKEN_UNAVAILABLE,
        });
      },
    );
  }
  return {
    token() {
      const time = now();
      if (!cached || cached.expiresAt - time <= RENEW_MS) renew();
      return cached && cached.expiresAt > time ? cached.token : undefined;
    },
    drop(token) {
      if (cached?.token !== token) return;
      cached = undefined;
      backOff();
    },
  };
}

function method(body: string): unknown {
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Reflect.get(value, 'method')
      : undefined;
  } catch {
    return undefined;
  }
}

function routable(url: string, init?: RequestInit) {
  const body = init?.body;
  if (url !== MAINNET_RPC_URL || typeof body !== 'string') return undefined;
  const called = method(body);
  return typeof called === 'string' && called !== BUYER_TRANSACTION_READ
    ? called
    : undefined;
}

async function complete(response: Response) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > RPC_PROXY_LIMITS.maxResponseBytes)
      throw new Error('RPC proxy answer too large.');
    chunks.push(chunk);
  }
  return new Response(Buffer.concat(chunks), {
    status: response.status,
    headers: response.headers,
  });
}

export function proxiedRpcFetch(
  tokens: RpcTokens,
  fetcher: RpcFetch = (url, init) => globalThis.fetch(url, init),
  report?: RouteReport,
  now: () => number = () => performance.now(),
): RpcFetch {
  const admit = proxyBreaker(now);
  const unbroken: SettleAttempt = () => {};
  return async (url, init) => {
    const called = routable(url, init);
    if (called === undefined) return fetcher(url, init);
    const sends = called === RPC_PROXY_SEND;
    const settle = sends ? unbroken : admit();
    const bearer = settle && tokens.token();
    if (!settle || bearer === undefined) {
      settle?.();
      return fetcher(url, init);
    }
    const attempt = new AbortController();
    const timer = setTimeout(
      () => attempt.abort(),
      sends ? BUYER_RPC_PROXY_ATTEMPT.sendMs : BUYER_RPC_PROXY_ATTEMPT.readMs,
    );
    try {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${bearer}`);
      const response = await fetcher(RPC_PROXY_URL, {
        ...init,
        headers,
        redirect: 'error',
        signal: init?.signal
          ? AbortSignal.any([init.signal, attempt.signal])
          : attempt.signal,
      });
      if (response.ok) {
        const answer = sends ? response : await complete(response);
        settle(true);
        return answer;
      }
      settle(requestRefused(response.status));
      if (response.status === RPC_PROXY_STATUS.unauthorized)
        tokens.drop(bearer);
      await response.body?.cancel().catch(() => {});
      report?.({ phase: DIAG.phases.PROXY, code: DIAG.codes.PROXY_REFUSED });
    } catch (error) {
      const cancelled = init?.signal?.aborted === true;
      settle(cancelled ? undefined : false);
      if (cancelled) throw error;
      report?.({
        phase: DIAG.phases.PROXY,
        code: DIAG.codes.PROXY_UNREACHABLE,
      });
    } finally {
      clearTimeout(timer);
    }
    return fetcher(url, init);
  };
}

export function routedRpc(
  role: { nodeId: string },
  sink?: DiagnosticSink,
  profile: {
    read: () => Promise<
      | { session?: { refreshToken: string; refreshExpiresAt: number } }
      | undefined
    >;
  } = buyerProfile(process.env, role.nodeId, BUYER_AUTH_KEYS),
  keys: readonly BuyerAuthKey[] = BUYER_AUTH_KEYS,
): RpcFetch {
  const diagnostics = createDiagnostics({
    component: DIAG.component,
    operation: DIAG.operation,
    phases: Object.values(DIAG.phases),
    codes: Object.values(DIAG.codes),
    level: DIAGNOSTIC_LEVELS.DEBUG,
    sink,
  });
  const report: RouteReport = (failure) =>
    diagnostics.start().report({
      ...failure,
      outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
      level: DIAGNOSTIC_LEVELS.DEBUG,
    });
  const tokens = rpcTokenSource({
    session: async () => (await profile.read())?.session,
    request: sessionRequest(BUYER_AUTH_ORIGIN, role.nodeId),
    nodeId: role.nodeId,
    keys,
    report,
  });
  return proxiedRpcFetch(tokens, undefined, report);
}
