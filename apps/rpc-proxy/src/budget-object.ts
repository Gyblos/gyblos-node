import { RPC_PROXY_STATUS as STATUS } from '@gyblos/config/rpc-proxy';
import { hasMethod } from '@gyblos/worker/bindings';

import type { BudgetPort } from './app';

export interface BudgetState {
  storage: {
    kv: {
      get(key: string): number | undefined;
      put(key: string, value: number): void;
    };
  };
}

export class RpcBudget {
  readonly #kv: BudgetState['storage']['kv'];

  constructor(state: BudgetState) {
    this.#kv = state.storage.kv;
  }

  async take(day: string, amount: number, cap: number): Promise<boolean> {
    const used = this.#kv.get(day) ?? 0;
    if (used + amount > cap) return false;
    this.#kv.put(day, used + amount);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    const take = parseTake(await request.json().catch(() => null));
    if (take === null) return Response.json({}, { status: STATUS.badRequest });
    return Response.json({
      allowed: await this.take(take.day, take.amount, take.cap),
    });
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const TAKE_URL = 'https://rpc-budget/take';

interface Take {
  day: string;
  amount: number;
  cap: number;
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function parseTake(value: unknown): Take | null {
  if (typeof value !== 'object' || value === null) return null;
  const day: unknown = Reflect.get(value, 'day');
  const amount: unknown = Reflect.get(value, 'amount');
  const cap: unknown = Reflect.get(value, 'cap');
  if (typeof day !== 'string' || !DAY.test(day)) return null;
  if (!positive(amount) || !positive(cap)) return null;
  return { day, amount, cap };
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
    take: async (day, amount, cap) => {
      const stub = namespace.get(namespace.idFromName('global'));
      const response = await stub.fetch(TAKE_URL, {
        method: 'POST',
        body: JSON.stringify({ day, amount, cap }),
      });
      const answer: unknown = await response.json();
      if (!response.ok || !isAllowed(answer))
        throw new Error('budget unavailable');
      return answer.allowed;
    },
  };
}
