import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recountedMeter } from '@gyblos/node/free-meter';
import type { ChatTokenizer } from '@gyblos/protocol/engine';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
} from './support/batch-block-product';

type TrackerMeter = ChatTokenizer & {
  stablePrefixTracker(): {
    stablePrefix: NonNullable<ChatTokenizer['stablePrefix']>;
  };
};
function trackedBlockMeter(stats: {
  chatCalls: number;
  statelessPrefixCalls: number;
  trackerFactories: number;
  trackedPrefixCalls: number;
}): TrackerMeter {
  const baseStablePrefix = blockTestMeter.stablePrefix;
  if (!baseStablePrefix) throw new Error('Missing block test frontier.');
  return {
    ...blockTestMeter,
    chat: (messages, tools, choice) => {
      stats.chatCalls++;
      return blockTestMeter.chat(messages, tools, choice);
    },
    stablePrefix: (text, target) => {
      stats.statelessPrefixCalls++;
      return baseStablePrefix(text, target);
    },
    stablePrefixTracker: () => {
      stats.trackerFactories++;
      return {
        stablePrefix: (text, target) => {
          stats.trackedPrefixCalls++;
          return baseStablePrefix(text, target);
        },
      };
    },
  };
}
void test('checkpoint metering reuses immutable input counts and append-only certified frontiers', async (t) => {
  const buyerStats = {
    chatCalls: 0,
    statelessPrefixCalls: 0,
    trackerFactories: 0,
    trackedPrefixCalls: 0,
  };
  const sellerStats = {
    chatCalls: 0,
    statelessPrefixCalls: 0,
    trackerFactories: 0,
    trackedPrefixCalls: 0,
  };
  const buyerMeter = trackedBlockMeter(buyerStats);
  const sellerMeter = trackedBlockMeter(sellerStats);
  const f = await blockProduct({
    meter: buyerMeter,
    offer(offers) {
      offers.live.meter = recountedMeter(sellerMeter);
    },
  });
  t.after(f.close);
  const value = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(value.text, BLOCK_TEXT);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '80');
  assert.equal(buyerStats.chatCalls, 1);
  assert.equal(sellerStats.chatCalls, 1);
  assert.equal(buyerStats.trackerFactories, 1);
  assert.equal(sellerStats.trackerFactories, 1);
  assert.equal(buyerStats.statelessPrefixCalls, 0);
  assert.equal(sellerStats.statelessPrefixCalls, 0);
  assert.ok(buyerStats.trackedPrefixCalls > 0);
  assert.ok(sellerStats.trackedPrefixCalls > 0);
});
