import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

type Rig = Awaited<ReturnType<typeof sessionRig>>;
const { maxRequests } = BATCH_SESSION_DEFAULTS;
const HALF_MINUTE = 30_000;
const hex = (text: string) => createHash('sha256').update(text).digest('hex');
const question = (index: number) => ({
  requestId: hex(`question ${index}`).slice(0, 32),
  requestDigest: hex(`digest ${index}`),
  maxAtomic: '200',
});
async function answer(rig: Rig, index: number, charge = '3') {
  const request = question(index);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, charge);
  const voucher = await rig.buyer.approve(bill, charge);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  await rig.buyer.acknowledge(request.requestId);
}
const journals = (rig: Rig) => [
  rig.buyerOptions.paths,
  rig.sellerOptions.paths,
];

void test('a channel answers far more questions than its journal keeps whole, and both journals stay small', async (t) => {
  const rig = await sessionRig({ depositAtomic: '1000000' });
  t.after(rig.dispose);
  await rig.open();
  const asked = 3 * maxRequests + 5;
  for (let index = 1; index <= asked; index++) await answer(rig, index);
  for (const paths of journals(rig)) {
    const stored = await inspectBatchSession(paths);
    assert.equal(stored?.snapshot.cumulativeAtomic, String(3 * asked));
    assert.equal(stored?.snapshot.reservedAtomic, '0');
    assert.equal(stored?.requestLimitReached, undefined);
    assert.equal(stored?.renewalLimitReached, undefined);
    assert.ok((await stat(paths.state)).size < 128 * 1024);
  }
  for (const index of [1, maxRequests, asked]) {
    await assert.rejects(rig.buyer.begin(question(index)), {
      code: SESSION_CODES.BINDING,
    });
    await assert.rejects(
      rig.seller().reserve(question(index), rig.terms.buyerNodeId),
      { code: SESSION_CODES.BINDING },
    );
  }
  const settlement = await rig.seller().close();
  assert.equal(settlement.chargedAtomic, String(3 * asked));
});

void test('a channel with as many questions as before keeps a journal that an earlier release reads', async (t) => {
  const rig = await sessionRig({ depositAtomic: '1000000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= maxRequests; index++) await answer(rig, index);
  for (const paths of journals(rig)) {
    const record = JSON.parse(await readFile(paths.state, 'utf8'));
    assert.equal(Object.keys(record.requests).length, maxRequests);
    assert.equal(record.folded, undefined);
    assert.equal(record.archive, undefined);
  }
});

for (const stopped of [0, 1])
  void test(`a channel stays open when its buyer pauses after ${maxRequests} questions (stopped before: ${stopped})`, async (t) => {
    const rig = await sessionRig({
      depositAtomic: '1000000',
      productionIdleWindows: true,
    });
    t.after(rig.dispose);
    await rig.open();
    if (stopped) {
      const request = question(0);
      await rig.buyer.begin(request);
      await rig.seller().reserve(request, rig.terms.buyerNodeId);
      assert.equal(
        await rig.seller().releaseUnbilled?.(request.requestId),
        true,
      );
      const { channelId } = rig.buyer.snapshot();
      await rig.buyer.releaseDeclined?.(channelId, request, false);
    }
    for (let index = 1; index <= maxRequests; index++) await answer(rig, index);
    for (const pause of [0, HALF_MINUTE, 4 * HALF_MINUTE]) {
      rig.time(rig.now() + pause);
      await rig.seller().tick();
      assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
    }
    await answer(rig, maxRequests + 1);
    assert.equal(
      rig.seller().snapshot().cumulativeAtomic,
      String(3 * (maxRequests + 1)),
    );
  });

void test('released request tombstones count toward the retained record limit', async (t) => {
  const { maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests: maxRequests });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests }));
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index < maxRequests; index++) await rig.serve(index, '0');
  const request = rig.request(maxRequests);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  await rig.seller().finish(request.requestId, '0');
  assert.equal(await rig.seller().releaseUnbilled?.(request.requestId), true);
  const closed = await rig.seller().tick();
  assert.equal(closed?.chargedAtomic, '0');
  assert.equal(closed?.refundedAtomic, rig.terms.depositAtomic);
});
