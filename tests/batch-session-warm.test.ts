import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const SELLER_STALE_MS = 300_000;

void test('a buyer forced exit between seller polls still settles every accepted voucher', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '5');
  rig.closing(true);
  await rig.serve(2, '12');
  assert.equal((await rig.seller().tick())?.chargedAtomic, '17');
});

void test('a seller refuses paid work after five minutes without a successful chain read', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 2 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  assert.equal(await rig.seller().tick(), undefined);
  const lastRead = rig.now();
  rig.outage(true);
  rig.time(lastRead + SELLER_STALE_MS - 1_000);
  await assert.rejects(rig.seller().tick());
  await rig.serve(2, '2');
  rig.time(lastRead + SELLER_STALE_MS + 1_000);
  await assert.rejects(rig.serve(3, '3'), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  rig.outage(false);
  assert.equal(await rig.seller().tick(), undefined);
  await rig.serve(4, '4');
});
