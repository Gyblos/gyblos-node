import assert from 'node:assert/strict';
import test from 'node:test';

void test('preview market reference is the median of at least three offers', async () => {
  const { marketMedian } =
    await import('../../lab/tools/desktop-preview/market');
  assert.equal(marketMedian([0.1, 0.2]), null);
  assert.equal(marketMedian([0.3, 0.1, 0.2]), 0.2);
  assert.equal(marketMedian([0.1, 0.2, 0.3, 0.4]), 0.25);
});

void test('preview suggests the closest free model by family, then size', async () => {
  const { similarFreeModel } =
    await import('../../lab/tools/desktop-preview/market');
  const models = [
    { id: 'llama', name: 'Llama 3.2 3B', free: true },
    { id: 'qwen-small', name: 'Qwen3 0.6B', free: true },
    { id: 'qwen-mid', name: 'Qwen3 8B', free: true },
    { id: 'qwen-paid', name: 'Qwen3 14B', free: false },
  ];
  assert.equal(similarFreeModel(models, 'Qwen3 30B')?.id, 'qwen-mid');
  assert.equal(similarFreeModel(models, 'Gemma 3 4B')?.id, 'llama');
  assert.equal(similarFreeModel([], 'Qwen3 30B'), undefined);
  const unsized = [
    { id: 'alpha', name: 'Alpha', free: true },
    { id: 'beta', name: 'Beta', free: true },
  ];
  assert.equal(similarFreeModel(unsized, 'Mystery')?.id, 'alpha');
});

void test('preview spending limit starts unset and zero is not a limit', async () => {
  const { accountBudgetSnapshot } =
    await import('../../lab/tools/desktop-preview/account-budget');
  assert.equal(accountBudgetSnapshot('0', [], false).limited, false);
});

void test('preview median counts only online offers at the same quantization (option B)', async () => {
  const { comparableMedian } =
    await import('../../lab/tools/desktop-preview/market');
  const offer = (input: number, quant: string, online = true) => ({
    input,
    quant,
    online,
  });
  const cheapest = offer(0.1, 'Q4_K_M');
  const offers = [
    cheapest,
    offer(0.2, 'Q4_K_M'),
    offer(0.3, 'Q8_0'),
    offer(0.4, 'FP16'),
  ];
  assert.equal(comparableMedian(offers, cheapest), null);
  assert.equal(
    comparableMedian([...offers, offer(0.5, 'Q4_K_M', false)], cheapest),
    null,
  );
  assert.equal(
    comparableMedian([...offers, offer(0.3, 'Q4_K_M')], cheapest),
    0.2,
  );
});
