import assert from 'node:assert/strict';
import test from 'node:test';

import { budgetPortFor, RpcBudget } from '@gyblos/rpc-proxy/budget-object';

function memoryState() {
  const values = new Map<string, unknown>();
  return {
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => {
          values.set(key, value);
        },
      },
    },
  };
}

const take = (
  day: string,
  amount: number,
  cap: number,
  account = '7',
  accountCap = cap,
) => ({ day, amount, cap, account, accountCap });

void test('the daily budget counts each call and refuses a take that would pass the cap', async () => {
  const budget = new RpcBudget(memoryState());
  assert.equal(await budget.take(take('2026-12-20', 3, 5)), true);
  assert.equal(await budget.take(take('2026-12-20', 3, 5)), false);
  assert.equal(await budget.take(take('2026-12-20', 2, 5)), true);
  assert.equal(await budget.take(take('2026-12-20', 1, 5)), false);
  assert.equal(await budget.take(take('2026-12-21', 5, 5)), true);
});

void test('concurrent takes never pass the cap', async () => {
  const budget = new RpcBudget(memoryState());
  const takes = Array.from({ length: 10 }, () =>
    budget.take(take('2026-12-20', 1, 5)),
  );
  const results = await Promise.all(takes);
  assert.equal(results.filter((allowed) => allowed).length, 5);
});

void test('one account cannot take more than its daily share, while others still can', async () => {
  const budget = new RpcBudget(memoryState());
  assert.equal(await budget.take(take('2026-12-20', 3, 100, '7', 4)), true);
  assert.equal(await budget.take(take('2026-12-20', 2, 100, '7', 4)), false);
  assert.equal(await budget.take(take('2026-12-20', 1, 100, '7', 4)), true);
  assert.equal(await budget.take(take('2026-12-20', 1, 100, '7', 4)), false);
  assert.equal(await budget.take(take('2026-12-20', 4, 100, '8', 4)), true);
  assert.equal(await budget.take(take('2026-12-21', 4, 100, '7', 4)), true);
});

void test('a take refused by the account share or the global cap counts against neither', async () => {
  const budget = new RpcBudget(memoryState());
  assert.equal(await budget.take(take('2026-12-20', 5, 6, '7', 4)), false);
  assert.equal(await budget.take(take('2026-12-20', 4, 6, '7', 4)), true);
  assert.equal(await budget.take(take('2026-12-20', 3, 6, '8', 4)), false);
  assert.equal(await budget.take(take('2026-12-20', 2, 6, '8', 4)), true);
});

function namespaceOf(budget: RpcBudget) {
  let gets = 0;
  return {
    gets: () => gets,
    namespace: {
      idFromName: (name: string) => name,
      get: () => {
        gets += 1;
        let used = false;
        return {
          fetch: async (input: string, init: RequestInit) => {
            if (used)
              throw new Error(
                'Cannot perform I/O on behalf of a different request',
              );
            used = true;
            return budget.fetch(new Request(input, init));
          },
        };
      },
    },
  };
}

void test('the budget port reaches the Durable Object through its fetch handler, not RPC', async () => {
  const { namespace } = namespaceOf(new RpcBudget(memoryState()));
  const port = budgetPortFor(namespace);
  assert.ok(port);
  assert.equal(await port.take(take('2026-12-20', 2, 3)), true);
});

void test('the budget port opens a new Durable Object stub for every take', async () => {
  const stubs = namespaceOf(new RpcBudget(memoryState()));
  const port = budgetPortFor(stubs.namespace);
  assert.ok(port);
  assert.equal(await port.take(take('2026-12-20', 2, 3)), true);
  assert.equal(await port.take(take('2026-12-20', 2, 3)), false);
  assert.equal(stubs.gets(), 2);
});

void test('the budget object refuses a malformed take', async () => {
  const budget = new RpcBudget(memoryState());
  for (const body of [
    '{"day":1}',
    JSON.stringify(take('2026-12-20', 1, 5, '0123')),
    JSON.stringify(take('2026-12-20', 1, 5, '7', 0)),
    JSON.stringify({ day: '2026-12-20', amount: 1, cap: 5 }),
  ]) {
    const response = await budget.fetch(
      new Request('https://budget/take', { method: 'POST', body }),
    );
    assert.equal(response.status, 400);
  }
});

void test('a late take for the previous day never resets the new day', async () => {
  const budget = new RpcBudget(memoryState());
  assert.equal(await budget.take(take('2026-12-22', 9, 10, '7', 10)), true);
  assert.equal(await budget.take(take('2026-12-21', 1, 10, '7', 10)), false);
  assert.equal(await budget.take(take('2026-12-22', 9, 10, '7', 10)), false);
  assert.equal(await budget.take(take('2026-12-22', 1, 10, '7', 10)), true);
});
