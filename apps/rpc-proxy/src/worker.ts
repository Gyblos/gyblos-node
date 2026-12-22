import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_STATUS as STATUS,
} from '@gyblos/config/rpc-proxy';
import { binding, isLimiter } from '@gyblos/worker/bindings';

import {
  createRpcProxyApp,
  type RpcProxyConfig,
  type RpcProxyDeps,
} from './app';
import { budgetPortFor } from './budget-object';

export { RpcBudget } from './budget-object';

const NAMES = {
  PROVIDER_URL: 'RPC_PROVIDER_URL',
  DAILY_CAP: 'RPC_DAILY_CAP',
  ACCOUNT_DAILY_CAP: 'RPC_ACCOUNT_DAILY_CAP',
  IP_LIMITER: 'RPC_IP_LIMITER',
  NODE_LIMITER: 'RPC_NODE_LIMITER',
  BUDGET: 'RPC_BUDGET',
} as const;

function capOf(bindings: unknown, name: string): number | null {
  const cap = Number(binding(bindings, name));
  return Number.isSafeInteger(cap) && cap >= 1 ? cap : null;
}

function providerConfig(bindings: unknown): RpcProxyConfig | null {
  const url = binding(bindings, NAMES.PROVIDER_URL);
  const dailyCap = capOf(bindings, NAMES.DAILY_CAP);
  const accountDailyCap = capOf(bindings, NAMES.ACCOUNT_DAILY_CAP);
  if (
    typeof url !== 'string' ||
    !url.startsWith('https://') ||
    dailyCap === null ||
    accountDailyCap === null
  )
    return null;
  return { upstreamUrl: url, dailyCap, accountDailyCap };
}

function dependenciesFor(bindings: unknown): RpcProxyDeps {
  const ip = binding(bindings, NAMES.IP_LIMITER);
  const node = binding(bindings, NAMES.NODE_LIMITER);
  return {
    config: providerConfig(bindings),
    keys: BUYER_AUTH_KEYS,
    limiters: {
      ip: isLimiter(ip) ? ip : null,
      node: isLimiter(node) ? node : null,
    },
    budget: budgetPortFor(binding(bindings, NAMES.BUDGET)),
    upstream: (url, init) => fetch(url, init),
    now: () => Date.now(),
  };
}

let app: ReturnType<typeof createRpcProxyApp> | undefined;

export default {
  async fetch(request: Request, bindings: unknown): Promise<Response> {
    try {
      app ??= createRpcProxyApp(dependenciesFor(bindings));
      return await app.fetch(request);
    } catch {
      return Response.json(
        { error: CODE.UNAVAILABLE },
        { status: STATUS.serviceUnavailable },
      );
    }
  },
};
