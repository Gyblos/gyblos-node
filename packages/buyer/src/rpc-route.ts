import { MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { RPC_PROXY_STATUS, RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import type { RpcFetch } from '@gyblos/node/request-timing';
import {
  BUYER_AUTH_ROUTES as ROUTES,
  verifyBuyerRpcAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { publicObject } from '@gyblos/protocol/public-validation';

import { sessionRequest, type SessionRequest } from './profile-login';

export interface RpcTokens {
  token: () => Promise<string | undefined>;
  drop: (token: string) => void;
}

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
}): RpcTokens {
  const now = options.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string | undefined> | undefined;
  let retryAt = 0;
  const live = () =>
    cached && cached.expiresAt > now() ? cached.token : undefined;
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
      return undefined;
    cached = { token: answer.rpcToken, expiresAt: verified.expiresAt };
    return cached.token;
  }
  async function renew() {
    const token = await issue().catch(() => undefined);
    if (token === undefined) retryAt = now() + RETRY_MS;
    return token ?? live();
  }
  return {
    async token() {
      if (cached && cached.expiresAt - now() > RENEW_MS) return cached.token;
      if (now() < retryAt) return live();
      return (pending ??= renew().finally(() => {
        pending = undefined;
      }));
    },
    drop(token) {
      if (cached?.token === token) cached = undefined;
    },
  };
}

function routable(url: string, init?: RequestInit) {
  return url === MAINNET_RPC_URL && typeof init?.body === 'string';
}

export function proxiedRpcFetch(
  tokens: RpcTokens,
  fetcher: RpcFetch = globalThis.fetch,
): RpcFetch {
  return async (url, init) => {
    const bearer = routable(url, init) ? await tokens.token() : undefined;
    if (bearer === undefined) return fetcher(url, init);
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${bearer}`);
    try {
      const response = await fetcher(RPC_PROXY_URL, {
        ...init,
        headers,
        redirect: 'error',
      });
      if (response.ok) return response;
      if (response.status === RPC_PROXY_STATUS.unauthorized)
        tokens.drop(bearer);
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (init?.signal?.aborted) throw error;
    }
    return fetcher(url, init);
  };
}

export function routedRpc(
  profile: {
    read: () => Promise<
      | { session?: { refreshToken: string; refreshExpiresAt: number } }
      | undefined
    >;
  },
  role: { nodeId: string },
  keys: readonly BuyerAuthKey[] = BUYER_AUTH_KEYS,
): RpcFetch {
  return proxiedRpcFetch(
    rpcTokenSource({
      session: async () => (await profile.read())?.session,
      request: sessionRequest(BUYER_AUTH_ORIGIN, role.nodeId),
      nodeId: role.nodeId,
      keys,
    }),
  );
}
