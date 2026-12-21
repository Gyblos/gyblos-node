import { RPC_PROXY_STATUS as STATUS } from '@gyblos/config/rpc-proxy';
import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';
import { hasMethod } from '@gyblos/worker/bindings';

import type { BudgetPort, BudgetTake } from './app';

export interface BudgetState {
  storage: {
    kv: {
      get(key: string): unknown;
      put(key: string, value: unknown): void;
    };
  };
}

const TOTAL_KEY = 'total';
const ACCOUNT_PREFIX = 'account:';
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const TAKE_URL = 'https://rpc-budget/take';

export class RpcBudget {
  readonly #kv: BudgetState['storage']['kv'];

  constructor(state: BudgetState) {
    this.#kv = state.storage.kv;
  }

  #used(key: string, day: string): number {
    const stored = this.#kv.get(key);
    if (!Array.isArray(stored) || typeof stored[0] !== 'string') return 0;
    if (stored[0] > day) return Infinity;
    return stored[0] === day && typeof stored[1] === 'number' ? stored[1] : 0;
  }

  async take(take: BudgetTake): Promise<boolean> {
    const account = ACCOUNT_PREFIX + take.account;
    const total = this.#used(TOTAL_KEY, take.day) + take.amount;
    const mine = this.#used(account, take.day) + take.amount;
    if (total > take.cap || mine > take.accountCap) return false;
    this.#kv.put(TOTAL_KEY, [take.day, total]);
    this.#kv.put(account, [take.day, mine]);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    const take = parseTake(await request.json().catch(() => null));
    if (take === null) return Response.json({}, { status: STATUS.badRequest });
    return Response.json({ allowed: await this.take(take) });
  }
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function parseTake(value: unknown): BudgetTake | null {
  if (typeof value !== 'object' || value === null) return null;
  const day: unknown = Reflect.get(value, 'day');
  const amount: unknown = Reflect.get(value, 'amount');
  const cap: unknown = Reflect.get(value, 'cap');
  const account: unknown = Reflect.get(value, 'account');
  const accountCap: unknown = Reflect.get(value, 'accountCap');
  if (typeof day !== 'string' || !DAY.test(day)) return null;
  if (typeof account !== 'string' || !BUYER_ACCOUNT_ID.test(account))
    return null;
  if (!positive(amount) || !positive(cap) || !positive(accountCap)) return null;
  return { day, amount, cap, account, accountCap };
}

function isAllowed(value: unknown): value is { allowed: boolean } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'allowed' in value &&
    typeof value.allowed === 'boolean'
  );
}

interface BudgetNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): {
    fetch(input: string, init: RequestInit): Promise<Response>;
  };
}

function isBudgetNamespace(value: unknown): value is BudgetNamespace {
  return hasMethod(value, 'idFromName') && hasMethod(value, 'get');
}

export function budgetPortFor(namespace: unknown): BudgetPort | null {
  if (!isBudgetNamespace(namespace)) return null;
  return {
    take: async (take) => {
      const stub = namespace.get(namespace.idFromName('global'));
      const response = await stub.fetch(TAKE_URL, {
        method: 'POST',
        body: JSON.stringify(take),
      });
      const answer: unknown = await response.json();
      if (!response.ok || !isAllowed(answer))
        throw new Error('budget unavailable');
      return answer.allowed;
    },
  };
}
