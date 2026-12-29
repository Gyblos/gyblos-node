import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { sessionRig } from './support/batch-session';

const SELLER_STALE_MS = BATCH_SESSION_DEFAULTS.chainStaleMs;
const FAR_SLOTS = 5_000_000n;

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
  await rig.seller().reserve(rig.request(4), rig.terms.buyerNodeId);
});

void test('a channel account the RPC does not find proves nothing: the seller keeps the channel but serves at most five more minutes', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 2 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  const opened = rig.now();
  rig.missingAccount();
  assert.equal(await rig.seller().tick(), undefined);
  assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
  await rig.serve(1, '1');
  rig.time(opened + SELLER_STALE_MS + 1_000);
  assert.equal(await rig.seller().tick(), undefined);
  await assert.rejects(rig.serve(2, '2'), { code: SESSION_CODES.UNAVAILABLE });
  rig.closing(false);
  assert.equal(await rig.seller().tick(), undefined);
  await rig.seller().reserve(rig.request(3), rig.terms.buyerNodeId);
});

void test('a node that stopped advancing keeps answering open, and does not renew the bound', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 2 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  assert.equal(await rig.seller().tick(), undefined);
  await rig.serve(1, '1');
  rig.frozenNode(true);
  rig.time(rig.now() + SELLER_STALE_MS + 1_000);
  assert.equal(await rig.seller().tick(), undefined);
  await assert.rejects(rig.serve(2, '1'), { code: SESSION_CODES.UNAVAILABLE });
  rig.frozenNode(false);
  assert.equal(await rig.seller().tick(), undefined);
  await rig.seller().reserve(rig.request(3), rig.terms.buyerNodeId);
});

void test('one read with a slot far ahead stops a seller for at most the stale bound', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 4 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  rig.nodeAheadBy(FAR_SLOTS);
  assert.equal(await rig.seller().tick(), undefined);
  rig.nodeAheadBy(0n);
  rig.time(rig.now() + SELLER_STALE_MS + 1_000);
  for (let poll = 0; poll < 2; poll++)
    assert.equal(await rig.seller().tick(), undefined);
  await rig.seller().reserve(rig.request(2), rig.terms.buyerNodeId);
});

void test('a poll that answers after a newer one does not take back its proof', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 3 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  rig.duringChainRead(() => held);
  const older = rig.seller().tick();
  rig.duringChainRead(async () => {});
  rig.time(rig.now() + SELLER_STALE_MS + 1_000);
  assert.equal(await rig.seller().tick(), undefined);
  release();
  await older;
  await rig.seller().reserve(rig.request(2), rig.terms.buyerNodeId);
});

void test('an open answer counts from when its read started, so a computer that slept during the read does not renew the bound', async (t) => {
  const rig = await sessionRig({ lifetimeMs: 2 * SELLER_STALE_MS });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  rig.duringChainRead(async () => {
    rig.time(rig.now() + SELLER_STALE_MS + 1_000);
  });
  assert.equal(await rig.seller().tick(), undefined);
  await assert.rejects(rig.serve(2, '1'), { code: SESSION_CODES.UNAVAILABLE });
});

void test('a seller past its chain-read bound refuses before generating; the buyer holds nothing reserved or uncertain and reports a declined request, never the sent prompt as unsent', async (t) => {
  const f = await batchPrepareFixture();
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(await f.rig.seller().tick(), undefined);
  const lastRead = f.rig.now();
  f.rig.outage(true);
  f.rig.time(lastRead + SELLER_STALE_MS + 1_000);
  const refused = await f.buyer
    .execute(await f.offers.quote(2), f.offers.input)
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  assert.ok(refused instanceof DeclinedChannelRequest);
  assert.equal(refused.code, SESSION_CODES.REQUEST_DECLINED);
  assert.equal(refused.nodeId, f.rig.terms.sellerNodeId);
  assert.equal('neverSent' in refused, false);
  assert.equal(f.offers.generations(), 1);
  assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '40');
  await f.rig.buyer.begin(f.rig.request(9));
});

void test('a channel the seller already closed is refused before generating and the buyer loses no money', async (t) => {
  const f = await batchPrepareFixture();
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal((await f.session.close()).chargedAtomic, '40');
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
  );
  assert.equal(f.offers.generations(), 1);
  assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
  const settled = await f.buyer.reconcile();
  assert.equal(settled?.chargedAtomic, '40');
  assert.equal(
    settled?.refundedAtomic,
    String(BigInt(f.rig.terms.depositAtomic) - 40n),
  );
});
