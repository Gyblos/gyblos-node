import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBatchSeller } from '@gyblos/payments-upto/batch-session';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

void test('an unused channel stays open past ten minutes and closes after one hour idle', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  await rig.open();
  const opened = rig.now();
  rig.time(opened + TEN_MINUTES_MS + 1000);
  assert.equal(await rig.seller().tick(), undefined);
  assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
  rig.time(opened + ONE_HOUR_MS - 1000);
  assert.equal(await rig.seller().tick(), undefined);
  rig.time(opened + ONE_HOUR_MS);
  const settlement = await rig.seller().tick();
  assert.ok(settlement);
  assert.equal(settlement.chargedAtomic, '0');
  assert.equal(settlement.refundedAtomic, rig.terms.depositAtomic);
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});
void test('a used channel still closes at ten minutes idle', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '145');
  rig.time(rig.now() + TEN_MINUTES_MS - 1000);
  assert.equal(await rig.seller().tick(), undefined);
  rig.time(rig.now() + 2000);
  assert.equal((await rig.seller().tick())?.chargedAtomic, '145');
});
void test('a channel whose only request was released is used and closes at ten minutes', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  await rig.seller().finish(request.requestId, '0');
  assert.equal(await rig.seller().releaseUnbilled?.(request.requestId), true);
  rig.time(rig.now() + TEN_MINUTES_MS + 1000);
  const settlement = await rig.seller().tick();
  assert.ok(settlement);
  assert.equal(settlement.chargedAtomic, '0');
  assert.equal(settlement.refundedAtomic, rig.terms.depositAtomic);
});
void test('a served zero-charge request keeps the channel used, so the unused window does not apply', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '0');
  rig.time(rig.now() + ONE_HOUR_MS + 1000);
  assert.equal(await rig.seller().tick(), undefined);
  assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
});
void test('a finished but unaccepted request closes at ten minutes, not one hour', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  await rig.seller().finish(request.requestId, '0');
  rig.time(rig.now() + TEN_MINUTES_MS + 1000);
  const settlement = await rig.seller().tick();
  assert.ok(settlement);
  assert.equal(settlement.chargedAtomic, '0');
});
void test('an interrupted opening is not idle-closed by the unused window', async (t) => {
  const rig = await sessionRig({
    productionIdleWindows: true,
    lifetimeMs: TWO_HOURS_MS,
  });
  t.after(rig.dispose);
  const payload = await rig.buyer.open();
  t.mock.method(rig.sellerOptions, 'observeOpening', async () => {
    throw new Error('Simulated observation outage');
  });
  await rig.restart();
  await assert.rejects(rig.seller().open(payload));
  rig.time(rig.now() + ONE_HOUR_MS + 1000);
  assert.equal(await rig.seller().tick(), undefined);
  assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPENING);
  assert.deepEqual(rig.calls, []);
});
void test('seller refuses a non-positive unused idle window', async () => {
  const rig = await sessionRig();
  await rig.dispose();
  await assert.rejects(
    createBatchSeller({ ...rig.sellerOptions, unusedIdleMs: 0 }),
    { code: CONTROL_CODES.INVALID },
  );
});
