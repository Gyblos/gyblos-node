import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionDependencies } from '@gyblos/buyer/option-refusals';
import {
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';

import { freeSellerFixture } from './support/free-seller';
import { answer, FIRST, SECOND } from './support/option-question';

const { JSON_OBJECT, SEED, TEMPERATURE } = REQUEST_OPTIONS;
const THIRD = 'c'.repeat(64);

void test('only a second seller that refuses the same optional option takes it from the question', async () => {
  const { quote } = await (await freeSellerFixture()).request();
  const { selection } = quote.offer;
  const { optionRefusals } = questionDependencies({
    select: async () => ({ nodeId: FIRST, quote }),
    execute: async () => answer,
  });
  const blame = (nodeId: string, name: RequestOption, droppable: boolean) =>
    optionRefusals.blame?.(
      { nodeId, quote },
      { names: [name], needed: droppable ? [] : [name], droppable },
    );
  const refusedElsewhere = () =>
    optionRefusals.refused(
      THIRD,
      selection,
      [JSON_OBJECT, SEED, TEMPERATURE],
      Date.now(),
    );
  blame(FIRST, JSON_OBJECT, false);
  blame(SECOND, TEMPERATURE, true);
  assert.deepEqual(refusedElsewhere(), []);
  blame(FIRST, SEED, true);
  assert.deepEqual(refusedElsewhere(), []);
  blame(FIRST, TEMPERATURE, true);
  assert.deepEqual(refusedElsewhere(), [TEMPERATURE]);
});
