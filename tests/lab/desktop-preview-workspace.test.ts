import assert from 'node:assert/strict';
import test from 'node:test';

void test('usage groups separate model costs and preserve missing measurements', async () => {
  const { modelUsage } = await import('../../lab/tools/desktop-preview/usage');
  const event = { model: 'Alpha', at: 12, chargeAtomic: '125', tokens: 9 };
  assert.deepEqual(
    modelUsage(
      [
        event,
        { ...event, tokens: null },
        { ...event, at: 9 },
        { ...event, at: 21 },
        { ...event, model: 'Beta', tokens: 0, chargeAtomic: '0' },
      ],
      10,
      20,
    ),
    [
      { model: 'Alpha', requests: 2, cost: 250n, tokens: 9, measured: 1 },
      { model: 'Beta', requests: 1, cost: 0n, tokens: 0, measured: 1 },
    ],
  );
});
