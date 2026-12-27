import assert from 'node:assert/strict';
import test from 'node:test';

import { modelRequestPoints } from '@gyblos/explorer/model-page';

const slots = ['2026-12-20', '2026-12-21', '2026-12-22'].map((day, index) => ({
  day,
  tick: day,
  start: index,
  end: index + 1,
}));
const requests = (headline: number) => ({ requests: { headline } });
const row = (
  coverage: 'final' | 'pending',
  paid: number | null = null,
  free: number | null = null,
) => ({
  coverage,
  paid: paid === null ? null : requests(paid),
  free: free === null ? null : requests(free),
});

void test("a model's request chart keeps an unmeasured period apart from zero", () => {
  const identity = { modelId: 'm', variant: null, quantization: null };
  const model = { ...identity, paid: requests(3), free: null };
  const seller = {
    models: [model],
    days: [row('final', 3), row('final'), row('pending')],
    error: null,
  };
  const points = modelRequestPoints(slots, model, [seller]);
  assert.deepEqual(
    points?.map(({ values }) => values),
    [
      [3, 0],
      [0, 0],
      [null, null],
    ],
  );
  assert.equal(points?.at(-1)?.note, 'pending');
});
