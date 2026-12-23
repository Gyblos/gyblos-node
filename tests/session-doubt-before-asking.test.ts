import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import {
  refusals,
  RetiredSellerChannel,
} from '@gyblos/buyer/session-retirement';
import { reviewedSelection } from '@gyblos/buyer/session-routing';

import { batchQuote } from './support/batch-quote';
import { none, POOL, prices } from './support/session-retirement';

const DOUBTFUL = 'doubtful';

async function asking(
  sellers: string[],
  unresolved: () => Promise<boolean> = async () => false,
  usable: string[] = [],
) {
  const { quote } = await batchQuote();
  const steps: string[] = [];
  const reviewed = reviewedSelection<string>(
    async (excluded, _signal, { pinnedNodeId }) => {
      const nodeId = [...sellers, DOUBTFUL].find(
        (id) => !excluded.has(id) && (!pinnedNodeId || id === pinnedNodeId),
      );
      if (!nodeId)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      steps.push(nodeId);
      return { nodeId, quote };
    },
    async () => [DOUBTFUL],
    async () => {
      steps.push('review');
      return unresolved();
    },
  );
  const ports = refusals(
    {},
    { ...POOL, doubtful: reviewed.doubtful },
    async () => usable,
    none,
  ).route<string>({
    free: async () => assert.fail('free route'),
    select: reviewed.select,
    paid: async ({ nodeId }) => {
      if (nodeId === 'refuses') throw new RetiredSellerChannel(nodeId);
      return nodeId;
    },
  });
  const signal = AbortSignal.timeout(3000);
  const select = (
    current = signal,
    policy: Parameters<typeof ports.select>[2] = { priceCeilings: prices },
  ) => ports.select(new Set(), current, policy);
  return { steps, ports, select, signal };
}

void test('a seller in doubt is not reviewed while another one takes the question', async () => {
  const { steps, select } = await asking(['healthy']);
  assert.equal((await select()).nodeId, 'healthy');
  assert.deepEqual(steps, ['healthy']);
});

for (const usable of [[], ['gone', 'other']])
  void test(`a seller that refuses is replaced without waiting for one in doubt (open channels: ${usable.length})`, async () => {
    const { steps, ports, select, signal } = await asking(
      ['refuses', 'healthy'],
      () => new Promise(() => {}),
      usable,
    );
    await ports.paid(await select(), signal);
    assert.equal((await select()).nodeId, 'healthy');
    assert.equal(steps.includes('review'), false);
  });

for (const [name, unresolved] of [
  ['clears', async () => false],
  ['stays in doubt', async () => true],
  ['fails', async () => Promise.reject(new Error('synthetic review failure'))],
] as const)
  void test(`the only seller left is asked after one review that ${name}`, async () => {
    const { steps, select } = await asking([], unresolved);
    assert.equal((await select()).nodeId, DOUBTFUL);
    assert.deepEqual(steps, ['review', DOUBTFUL]);
    await select();
    assert.deepEqual(steps, ['review', DOUBTFUL, DOUBTFUL]);
  });

void test('a pinned seller that fails is not followed by a wait for another one in doubt', async () => {
  const { steps, select } = await asking([], () => new Promise(() => {}));
  const pin = { priceCeilings: prices, pinnedNodeId: 'pinned' };
  await assert.rejects(select(undefined, pin), FreeSelectionFailure);
  assert.deepEqual(steps, []);
});

void test('a pinned seller in doubt is still reviewed before it is asked', async () => {
  const { steps, select } = await asking([]);
  const pin = { priceCeilings: prices, pinnedNodeId: DOUBTFUL };
  assert.equal((await select(undefined, pin)).nodeId, DOUBTFUL);
  assert.deepEqual(steps, ['review', DOUBTFUL]);
});

void test('a question cancelled during the review asks nobody', async () => {
  const { steps, select } = await asking([], () => new Promise(() => {}));
  const cancel = new AbortController();
  const chosen = select(cancel.signal);
  setTimeout(() => cancel.abort(new Error('synthetic cancel')), 50);
  await assert.rejects(chosen, { message: 'synthetic cancel' });
  assert.deepEqual(steps, ['review']);
});

void test('a seller the buyer chose is not reviewed here', async () => {
  const select = async () => assert.fail('not asked');
  const reviewed = reviewedSelection(select, undefined, async () => false);
  assert.equal(reviewed.doubtful, undefined);
  assert.equal(reviewed.select, select);
});
