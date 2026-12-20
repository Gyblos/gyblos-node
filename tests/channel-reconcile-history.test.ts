import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionObserver,
  finalizedRequestCharge,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import {
  observedSettlement,
  settlementHistory,
} from './support/settlement-observation';
import { signatureOf } from './support/upto-chain-history';

void test('request review stops at the historical distribution and reads no later receipts', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const settlement = await rig.seller().close();
  const { terms, buyerOptions } = rig;
  let later = 0;
  const history = await settlementHistory(
    buyerOptions.paths,
    settlement,
    () => {
      later++;
    },
  );
  assert.ok(history);
  const fetch = t.mock.method(globalThis, 'fetch', history.fetcher);
  const charge = await finalizedRequestCharge(
    buyerOptions.paths,
    'http://127.0.0.1:9',
    {
      channelId: settlement.channelId,
      sellerNodeId: terms.sellerNodeId,
      requestId: rig.request(1).requestId,
      baseAtomic: '0',
    },
    {
      version: BUYER_API.VERSION,
      policyId: 'test',
      model: 'test',
      maxTokens: 1,
      maxAtomic: '100',
      network: terms.network,
      mint: terms.mint,
      payer: terms.buyer,
    },
    t.signal,
  );
  assert.equal(charge?.chargeAtomic, '40');
  assert.equal(later, 0);
  assert.equal(fetch.mock.callCount(), 6);
  const observer = batchSessionObserver({
    paths: buyerOptions.paths,
    terms,
    rpcUrl: 'http://127.0.0.1:9',
  });
  await assert.rejects(rig.buyer.reconcile(observer.historicalSettlement), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
  assert.equal(later, 0);
  assert.equal(fetch.mock.callCount(), 12);
  const observed = await rig.buyer.reconcile(observer.settlement);
  assert.equal(fetch.mock.callCount(), 19);
  assert.deepEqual(observed, settlement);
  assert.equal(later, 1);
});

void test('distinct synthetic closes preserve their signatures and cannot settle a different channel', async (t) => {
  const a = await sessionRig();
  const b = await sessionRig();
  t.after(a.dispose);
  t.after(b.dispose);
  await a.open();
  await b.open();
  const first = await a.seller().close();
  const second = await b.seller().close();
  const own = await observedSettlement(a.buyerOptions.paths, {
    ...first,
    transaction: signatureOf(11),
  });
  const foreign = await observedSettlement(b.buyerOptions.paths, {
    ...second,
    transaction: signatureOf(12),
  });
  assert.ok(own && foreign);
  assert.notEqual(own.channelId, foreign.channelId);
  assert.notEqual(first.transaction, second.transaction);
  assert.equal(own.transaction, signatureOf(11));
  assert.equal(foreign.transaction, signatureOf(12));
  await assert.rejects(
    a.buyer.reconcile(async () => foreign),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.equal(a.buyer.snapshot().state, SESSION_STATES.OPEN);
  assert.deepEqual(await a.buyer.reconcile(async () => own), own);
});
