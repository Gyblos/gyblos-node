import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { batchRequest, makeBatch } from '@gyblos/gateway/merchant-batch';
import { runMerchantHost } from '@gyblos/gateway/merchant-host';
import { openMerchantJournal } from '@gyblos/gateway/merchant-journal';
import { createMerchantSeller } from '@gyblos/gateway/merchant-runtime';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { line, result } from './support/gateway-merchant-journal';
import { backends, managedRig, pair } from './support/gateway-merchant-runtime';

const review = { message: 'payment_pending_review' };
async function fixture(t: TestContext) {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('unexpected HTTP request'),
  );
  const rig = await managedRig();
  await rig.dispose();
  rig.time(Date.now());
  rig.terms.expiresAt = rig.now() + 3_600_000;
  const peers = await pair(rig);
  t.after(() => peers.buyer.dispose());
  const { buyerNodeId, sellerNodeId } = rig.terms;
  const path = join(rig.root, 'seller.sqlite');
  const settings = {
    GATEWAY_MERCHANT_ROLE: P2P_ROLES.SELLER,
    GATEWAY_MERCHANT_HOME: rig.root,
    GATEWAY_MERCHANT_TERMS: JSON.stringify(rig.terms),
  };
  let attempted = 0;
  const close = (extra: Record<string, string> = {}) =>
    runMerchantHost(
      { ...settings, ...extra },
      ['close'],
      new AbortController().signal,
      {
        async runtime(environment) {
          assert.ok(!JSON.stringify(environment).includes('canary'));
          const local = await createMerchantSeller({
            backend: backends(rig).seller,
            terms: rig.terms,
            now: rig.now,
          });
          return {
            ...local,
            journalPath: path,
            async open() {
              return assert.fail('unexpected opening');
            },
            async close() {
              attempted++;
              return local.close();
            },
          };
        },
        listen: async () => assert.fail('unexpected listener'),
        bridge: async () => assert.fail('unexpected bridge'),
        operator: () => assert.fail('unexpected buyer'),
        handler: () => assert.fail('unexpected engine handler'),
      },
    );
  return {
    rig,
    peers,
    path,
    close,
    attempted: () => attempted,
    journal: () =>
      openMerchantJournal({
        role: P2P_ROLES.SELLER,
        buyerNodeId,
        sellerNodeId,
        path,
      }),
  };
}

void test('a seller can settle its last acknowledged total offline from the operator and the buyer reconciles afterwards', async (t) => {
  const { peers, rig, journal, close, attempted } = await fixture(t);
  const opened = await peers.buyer.open(peers.seller.open);
  const seller = peers.seller.active();
  const buyer = peers.buyer.buyer;
  const entry = line();
  const manifest = makeBatch(opened, [entry]);
  const request = batchRequest(manifest);
  const batch = request.requestId;
  const store = journal();
  store.begin(manifest);
  await buyer.begin(request);
  await seller.reserve(request, rig.terms.buyerNodeId);
  store.reserve(batch);
  store.start(batch, entry.requestId);
  store.record(batch, result(entry.requestId, '17'));
  const invoice = await seller.finish(batch, '17');
  const voucher = await buyer.approve(invoice, '17');
  await seller.accept(invoice, voucher, rig.terms.buyerNodeId);
  store.approve(batch, invoice.cumulativeAtomic);
  store.acknowledge(batch);
  await buyer.acknowledge(batch);
  store.close();
  await peers.seller.dispose();
  await close();
  assert.equal(attempted(), 1);
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
  assert.equal(buyer.snapshot().state, SESSION_STATES.OPEN);
  const settled = await peers.buyer.reconcile();
  assert.equal(settled?.channelId, opened.channelId);
  assert.equal(settled?.chargedAtomic, '17');
  assert.equal(settled?.refundedAtomic, '999983');
  await assert.rejects(close(), review);
  assert.equal(attempted(), 1);
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});

void test('local seller close ignores transport settings and refuses to retry an uncertain settlement', async (t) => {
  const { peers, rig, journal, close, attempted } = await fixture(t);
  await peers.buyer.open(peers.seller.open);
  journal().close();
  await peers.seller.dispose();
  rig.confirmed(false);
  await assert.rejects(
    close({
      GATEWAY_MERCHANT_OFFER: 'offer-canary',
      GATEWAY_MERCHANT_PORT: 'port-canary',
      GATEWAY_MERCHANT_ENGINE: 'engine-canary',
      GATEWAY_MERCHANT_TOKEN: 'merchant-canary',
      GATEWAY_TOKEN: 'bridge-canary',
      GATEWAY_ORIGIN: 'origin-canary',
    }),
  );
  assert.equal(attempted(), 1);
  await assert.rejects(close(), review);
  assert.equal(attempted(), 1);
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
  rig.confirmed(true);
  assert.equal((await peers.buyer.reconcile())?.chargedAtomic, '0');
});

void test('all four unresolved seller journal phases block local settlement after restart', async (t) => {
  const { peers, rig, journal, close, attempted } = await fixture(t);
  const snapshot = await peers.buyer.open(peers.seller.open);
  await peers.seller.dispose();
  const entry = line();
  const manifest = makeBatch(snapshot, [entry]);
  const batch = batchRequest(manifest).requestId;
  const store = journal();
  t.after(() => store.close());
  store.begin(manifest);
  await assert.rejects(close(), review);
  store.reserve(batch);
  await assert.rejects(close(), review);
  store.start(batch, entry.requestId);
  store.record(batch, result(entry.requestId, '17'));
  await assert.rejects(close(), review);
  store.approve(batch, '17');
  await assert.rejects(close(), review);
  assert.equal(attempted(), 0);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('an existing seller journal cannot authorize an opening during local settlement', async (t) => {
  const { peers, rig, journal, close, attempted } = await fixture(t);
  await peers.seller.dispose();
  journal().close();
  await assert.rejects(close(), review);
  assert.equal(attempted(), 0);
  assert.deepEqual(rig.calls, []);
});

void test('local settlement refuses to create a missing journal even when the channel exists', async (t) => {
  const { peers, rig, path, close, attempted } = await fixture(t);
  await peers.seller.dispose();
  await assert.rejects(close(), review);
  assert.equal(existsSync(path), false);
  const service = await createMerchantSeller({
    backend: backends(rig).seller,
    terms: rig.terms,
    now: rig.now,
  });
  await peers.buyer.open(service.open);
  await service.dispose();
  await assert.rejects(close(), review);
  assert.equal(existsSync(path), false);
  assert.equal(attempted(), 0);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('an outstanding native reservation blocks settlement even with an empty side journal', async (t) => {
  const { peers, rig, journal, close, attempted } = await fixture(t);
  const snapshot = await peers.buyer.open(peers.seller.open);
  const request = batchRequest(makeBatch(snapshot, [line()]));
  await peers.seller.active().reserve(request, rig.terms.buyerNodeId);
  await peers.seller.dispose();
  journal().close();
  await assert.rejects(close(), review);
  assert.equal(attempted(), 0);
  assert.deepEqual(rig.calls, ['deposit']);
});
