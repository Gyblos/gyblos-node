import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionObserver,
  finalizedRequestCharge,
  historicalSettlementReader,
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
import {
  eligibility,
  landedDeposit,
  RENT_FAILURE,
  unsentRig,
  withRpc,
} from './support/unsent-opening';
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
  const read = historicalSettlementReader();
  const historical = (channelId: string) =>
    read(
      { terms, paths: buyerOptions.paths, rpcUrl: 'http://127.0.0.1:9' },
      channelId,
      t.signal,
    );
  await assert.rejects(rig.buyer.reconcile(historical), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
  assert.equal(later, 0);
  assert.equal(fetch.mock.callCount(), 12);
  assert.ok(await historical(settlement.channelId));
  assert.equal(fetch.mock.callCount(), 17);
  const observed = await rig.buyer.reconcile(observer.settlement);
  assert.equal(fetch.mock.callCount(), 24);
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

void test('an opening scan stops at the finalized RPC budget without granting a close', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const {
    terms,
    buyerOptions: { paths },
  } = rig;
  const channelId = rig.buyer.snapshot().channelId;
  let calls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      calls++;
      const { id, method } = JSON.parse(String(init.body));
      const result =
        method === 'getGenesisHash'
          ? terms.network.split(':')[1]
          : method === 'getEpochInfo'
            ? { absoluteSlot: 10, blockHeight: 10 }
            : method === 'getSignaturesForAddress'
              ? Array.from({ length: 31 }, (_, i) => ({
                  signature: signatureOf(i),
                  err: null,
                }))
              : null;
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  );
  const observer = batchSessionObserver({
    terms,
    paths,
    rpcUrl: 'http://127.0.0.1:9',
  });
  await assert.rejects(observer.settlement(channelId, t.signal), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(calls, 32);
  assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
});

void test('a cached opening never hides new funding after an observed distribution', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const {
    terms,
    buyerOptions: { paths },
  } = rig;
  const close = await rig.seller().close();
  const initial = await settlementHistory(paths, close);
  const later = await settlementHistory(paths, close, () => {});
  assert.ok(initial && later);
  let reads = 0;
  let changed = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    const response = await (changed ? later : initial).fetcher(url, init);
    if (method !== 'getTransaction') return response;
    if (params[1].encoding === 'base64') reads++;
    const answer = await response.json();
    if (
      changed &&
      answer.result.meta.preTokenBalances.length === 0 &&
      answer.result.meta.postTokenBalances.length === 0
    )
      answer.result.meta.postTokenBalances.push({
        owner: close.channelId,
        mint: terms.mint,
        uiTokenAmount: { amount: '25' },
      });
    return Response.json(answer);
  });
  const observer = batchSessionObserver({
    terms,
    paths,
    rpcUrl: 'http://127.0.0.1:9',
  });
  const read = historicalSettlementReader();
  const options = { terms, paths, rpcUrl: 'http://127.0.0.1:9' };
  assert.ok(await read(options, close.channelId, t.signal));
  assert.ok(await read(options, close.channelId, t.signal));
  assert.equal(reads, 1);
  changed = true;
  await assert.rejects(rig.buyer.reconcile(observer.settlement), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
  assert.equal(reads, 2);
});

void test('failed opening lookups respect the same observation budget', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  let calls = 0;
  const rpc = withRpc(rig.local.rpc, {
    getSignaturesForAddress: () => ({
      send: async () =>
        Array.from({ length: 40 }, (_, index) => ({
          signature: signatureOf(index),
          err: RENT_FAILURE,
          slot: deposit.slot,
          confirmationStatus: 'finalized',
        })),
    }),
    getTransaction: () => ({
      send: async () => {
        calls++;
        return null;
      },
    }),
  });
  await eligibility(rig.rig, 1_800_000_000_000, rpc, rig.records, rig.release);
  assert.equal(rig.released.length, 0);
  assert.equal(calls, 30);
});
