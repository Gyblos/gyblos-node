import assert from 'node:assert/strict';
import test from 'node:test';

import {
  reclaimableChannels,
  reclaimBatches,
  type RentChannel,
  type RentReclaimRule,
} from '@gyblos/core/rent-reclaim';

const DISTRIBUTED = 3;
const RULE: RentReclaimRule = {
  distributedStatus: DISTRIBUTED,
  rentPayer: 'seller-fee-payer',
  currentSlot: 1_601n,
  openSlotWindow: 1_500n,
};

const channel = (
  channelId: string,
  status: number,
  openSlot: bigint,
  rentPayer = 'seller-fee-payer',
): RentChannel => ({ channelId, status, openSlot, rentPayer });

void test('only distributed channels of this rent payer past the open-slot window are reclaimed', () => {
  const found = reclaimableChannels(
    [
      channel('due', DISTRIBUTED, 100n),
      channel('window-not-passed', DISTRIBUTED, 101n),
      channel('open', 0, 100n),
      channel('sealed', 1, 100n),
      channel('closing', 2, 100n),
      channel('other-rent-payer', DISTRIBUTED, 100n, 'someone-else'),
      channel('also-due', DISTRIBUTED, 0n),
    ],
    RULE,
  );
  assert.deepEqual(found, ['due', 'also-due']);
});

void test('the open-slot window is strict: a channel is due only after openSlot plus the window', () => {
  assert.deepEqual(
    reclaimableChannels([channel('edge', DISTRIBUTED, 101n)], {
      ...RULE,
      currentSlot: 1_601n,
    }),
    [],
  );
  assert.deepEqual(
    reclaimableChannels([channel('edge', DISTRIBUTED, 101n)], {
      ...RULE,
      currentSlot: 1_602n,
    }),
    ['edge'],
  );
});

void test('reclaim batches keep order and hold at most the given number of channels', () => {
  assert.deepEqual(reclaimBatches(['a', 'b', 'c', 'd', 'e'], 2), [
    ['a', 'b'],
    ['c', 'd'],
    ['e'],
  ]);
  assert.deepEqual(reclaimBatches([], 16), []);
  assert.throws(() => reclaimBatches(['a'], 0), RangeError);
});
