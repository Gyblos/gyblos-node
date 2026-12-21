import assert from 'node:assert/strict';
import test from 'node:test';

import { RpcBudget } from '@gyblos/rpc-proxy/budget-object';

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
