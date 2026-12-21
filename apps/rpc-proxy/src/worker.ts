import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_STATUS as STATUS,
} from '@gyblos/config/rpc-proxy';
import { binding, hasMethod, isLimiter } from '@gyblos/worker/bindings';

import {
  createRpcProxyApp,
  type BudgetPort,
  type RpcProxyConfig,
  type RpcProxyDeps,
} from './app';

export { RpcBudget } from './budget-object';

const NAMES = {
  PROVIDER_URL: 'RPC_PROVIDER_URL',
  DAILY_CAP: 'RPC_DAILY_CAP',
  IP_LIMITER: 'RPC_IP_LIMITER',
  NODE_LIMITER: 'RPC_NODE_LIMITER',
  BUDGET: 'RPC_BUDGET',
} as const;

interface BudgetNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { take(day: string, amount: number, cap: number): boolean };
}

function isBudgetNamespace(value: unknown): value is BudgetNamespace {
  return hasMethod(value, 'idFromName') && hasMethod(value, 'get');
}

function providerConfig(bindings: unknown): RpcProxyConfig | null {
  const url = binding(bindings, NAMES.PROVIDER_URL);
  const cap = Number(binding(bindings, NAMES.DAILY_CAP));
  if (
    typeof url !== 'string' ||
    !url.startsWith('https://') ||
    !Number.isSafeInteger(cap) ||
    cap < 1
  )
    return null;
  return { upstreamUrl: url, dailyCap: cap };
}

function budgetPort(bindings: unknown): BudgetPort | null {
  const namespace = binding(bindings, NAMES.BUDGET);
  if (!isBudgetNamespace(namespace)) return null;
  const stub = namespace.get(namespace.idFromName('global'));
  return {
    take: async (day, amount, cap) => stub.take(day, amount, cap),
  };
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
    budget: budgetPort(bindings),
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
