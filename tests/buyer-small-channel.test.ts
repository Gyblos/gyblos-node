import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { rechargingPool } from './support/recharging-pool';

const SMALL = '12000';
const LATER = '170000';
const SHORT = 100;
const LONG = 1998;

async function smallChannel(t: TestContext, supported: boolean) {
  let wallet = SMALL;
  const f = await rechargingPool(t, {
    supported,
    openingAtomic: SMALL,
    wallet: async () => wallet,
  });
  await f.ask(SHORT);
  const opened = await f.stored();
  assert.equal(opened?.terms.depositAtomic, SMALL);
  wallet = LATER;
  return { ...f, opened };
}

void test('a channel opened with a small deposit is recharged for a longer question once the wallet has money', async (t) => {
  const { ask, stored, opened } = await smallChannel(t, true);
  const { approval } = await ask(LONG);
  assert.equal(BigInt(approval.depositAtomic) > BigInt(SMALL), true);
  const now = await stored();
  assert.equal(now?.snapshot.channelId, opened.snapshot.channelId);
});

void test('with a seller that cannot recharge, a longer question closes the small channel to open a larger one', async (t) => {
  const { ask, stored, opened, rig } = await smallChannel(t, false);
  await assert.rejects(ask(LONG));
  const now = await stored();
  assert.notEqual(now?.snapshot.channelId, opened.snapshot.channelId);
  const closed = await rig.observe(opened.snapshot.channelId);
  assert.equal(closed?.chargedAtomic, opened.snapshot.cumulativeAtomic);
});
