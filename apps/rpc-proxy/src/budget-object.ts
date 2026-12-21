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
}
