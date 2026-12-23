import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reviewedSelection } from '@gyblos/buyer/session-routing';

import { batchQuote } from './support/batch-quote';
import { prices } from './support/session-retirement';

const DOUBTFUL = 'doubtful';

async function selection(unresolved: (nodeId: string) => Promise<boolean>) {
  const { quote } = await batchQuote();
  const steps: string[] = [];
  const reviewed = reviewedSelection<string>(
    async (excluded) => {
      steps.push(excluded.has(DOUBTFUL) ? 'ask the others' : 'ask it');
      return { nodeId: DOUBTFUL, quote };
    },
    async () => [DOUBTFUL],
    async (nodeId) => {
      steps.push('review');
      return unresolved(nodeId);
    },
  );
  const ask = (excluded: string[], signal = AbortSignal.timeout(3000)) =>
    reviewed.select(new Set(excluded), signal, { priceCeilings: prices });
  return { steps, reviewed, ask };
}

void test('a seller in doubt is reviewed only before it is asked itself', async () => {
  const { steps, reviewed, ask } = await selection(async () => false);
  await ask([]);
  assert.deepEqual(await reviewed.doubtful?.(), [DOUBTFUL]);
  await ask([DOUBTFUL]);
  assert.deepEqual(steps, ['ask it', 'ask the others']);
  await ask([]);
  assert.deepEqual(steps.slice(2), ['review', 'ask it']);
});

void test('a seller that stays in doubt is still asked', async () => {
  for (const outcome of [
    async () => true,
    async () => Promise.reject(new Error('synthetic review failure')),
  ]) {
    const { steps, reviewed, ask } = await selection(outcome);
    await reviewed.doubtful?.();
    await ask([]);
    assert.deepEqual(steps, ['review', 'ask it']);
  }
});

void test('a question cancelled during the review asks nobody', async () => {
  const { steps, reviewed, ask } = await selection(() => new Promise(() => {}));
  await reviewed.doubtful?.();
  const cancel = new AbortController();
  const asking = ask([], cancel.signal);
  cancel.abort(new Error('synthetic cancel'));
  await assert.rejects(asking, { message: 'synthetic cancel' });
  assert.deepEqual(steps, ['review']);
});

void test('a seller the buyer chose is not reviewed here', async () => {
  const select = async () => assert.fail('not asked');
  const reviewed = reviewedSelection(select, undefined, async () => false);
  assert.equal(reviewed.doubtful, undefined);
  assert.equal(reviewed.select, select);
});
