import assert from 'node:assert/strict';
import test from 'node:test';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { routeLimits } from '../packages/buyer/src/free-context';
import {
  chosen,
  nodeId,
  NOW,
  request,
  select,
  seller,
} from './support/seller-selection-fixture';

void test('model levels include only reachable offers within price limits', () => {
  const limits = routeLimits({
    request: request(),
    sellers: [
      seller(1, { reasoning: [REASONING_LEVELS.HIGH] }),
      seller(2, { reasoning: [REASONING_LEVELS.MEDIUM], input: '1000' }),
    ],
    configured: new Set([nodeId(1), nodeId(2)]),
    open: false,
    now: NOW,
  });
  assert.deepEqual(limits?.reasoning, ['high']);
});

void test('free discovery never advertises paid reasoning or a free non-off level', () => {
  const free = seller(1, { input: '0', output: '0' });
  const paid = seller(2);
  const input = {
    request: request(),
    sellers: [free, paid],
    configured: new Set<string>(),
    open: true,
    now: NOW,
  };
  assert.deepEqual(routeLimits(input)?.reasoning, ['off']);
  assert.deepEqual(routeLimits({ ...input, paidAuto: true })?.reasoning, [
    'off',
    'high',
  ]);
  assert.equal(
    routeLimits({
      ...input,
      sellers: [
        seller(3, {
          input: '0',
          output: '0',
          reasoning: [REASONING_LEVELS.HIGH],
        }),
      ],
    }),
    undefined,
  );
});

void test('only paid offers can win a non-off request, including a mixed Auto pool and pin', () => {
  const free = seller(1, { input: '0', output: '0' });
  const paid = seller(2);
  assert.deepEqual(
    chosen(select([free, paid])).map((item) => item.nodeId),
    [nodeId(2)],
  );
  assert.deepEqual(select([free], { pinnedNodeId: nodeId(1) }), {
    ok: false,
    code: SELLER_SELECTION_CODES.PINNED_REJECTED,
  });
  assert.deepEqual(
    select([free, paid], { request: request({ maxAtomic: '0' }) }),
    { ok: false, code: SELLER_SELECTION_CODES.LEVEL_UNSUPPORTED },
  );
});
