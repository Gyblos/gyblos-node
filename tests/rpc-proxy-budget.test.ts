import assert from 'node:assert/strict';
import test from 'node:test';

import { budgetPortFor, RpcBudget } from '@gyblos/rpc-proxy/budget-object';

function memoryState() {
  const values = new Map<string, number>();
  return {
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: number) => {
          values.set(key, value);
        },
      },
    },
  };
}

void test('the daily budget counts each call and refuses a take that would pass the cap', async () => {
  const budget = new RpcBudget(memoryState());
  assert.equal(await budget.take('2026-12-20', 3, 5), true);
  assert.equal(await budget.take('2026-12-20', 3, 5), false);
  assert.equal(await budget.take('2026-12-20', 2, 5), true);
  assert.equal(await budget.take('2026-12-20', 1, 5), false);
  assert.equal(await budget.take('2026-12-21', 5, 5), true);
});

void test('concurrent takes never pass the cap', async () => {
  const budget = new RpcBudget(memoryState());
  const takes = Array.from({ length: 10 }, () =>
    budget.take('2026-12-20', 1, 5),
  );
  const results = await Promise.all(takes);
  assert.equal(results.filter((allowed) => allowed).length, 5);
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
  assert.equal(await port.take('2026-12-20', 2, 3), true);
});

void test('the budget port opens a new Durable Object stub for every take', async () => {
  const stubs = namespaceOf(new RpcBudget(memoryState()));
  const port = budgetPortFor(stubs.namespace);
  assert.ok(port);
  assert.equal(await port.take('2026-12-20', 2, 3), true);
  assert.equal(await port.take('2026-12-20', 2, 3), false);
  assert.equal(stubs.gets(), 2);
});

void test('the budget object refuses a malformed take', async () => {
  const budget = new RpcBudget(memoryState());
  const response = await budget.fetch(
    new Request('https://budget/take', { method: 'POST', body: '{"day":1}' }),
  );
  assert.equal(response.status, 400);
});
