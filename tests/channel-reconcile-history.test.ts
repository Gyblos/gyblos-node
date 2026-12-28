import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT, UPTO_ERROR_CODES } from 'x402-upto-metered';

import {
  batchSessionObserver,
  finalizedRequestCharge,
  historicalSettlement,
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

void test('request review finds the historical distribution behind a later transaction', async (t) => {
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
  assert.equal(later, 1);
  assert.equal(fetch.mock.callCount(), 6);
  const observer = batchSessionObserver({
    paths: buyerOptions.paths,
    terms,
    rpcUrl: 'http://127.0.0.1:9',
  });
  const historical = (channelId: string) =>
    historicalSettlement(
      { terms, paths: buyerOptions.paths, rpcUrl: 'http://127.0.0.1:9' },
      channelId,
      t.signal,
    );
  assert.ok(await historical(settlement.channelId));
  const observed = await rig.buyer.reconcile(observer.settlement);
  assert.deepEqual(observed, settlement);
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

for (const readable of [false, true])
  void test(`an unproven opening ${readable ? 'stops at the RPC budget and keeps its place' : 'with an unreadable receipt'} without granting a close`, async (t) => {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    const {
      terms,
      buyerOptions: { paths },
    } = rig;
    const channelId = rig.buyer.snapshot().channelId;
    const { opening } = JSON.parse(await readFile(paths.state, 'utf8'));
    const slot =
      Number(opening.channelConfig.openSlot) +
      UPTO_CHANNEL_ACCOUNT.openSlotWindow +
      1;
    const listed = Array.from({ length: 40 }, (_, i) => signatureOf(40 - i));
    let calls = 0;
    const receipts: string[] = [];
    t.mock.method(
      globalThis,
      'fetch',
      async (_url: string, init: RequestInit) => {
        calls++;
        const { id, method, params } = JSON.parse(String(init.body));
        const answers: Record<string, () => unknown> = {
          getGenesisHash: () => terms.network.split(':')[1],
          getEpochInfo: () => ({ absoluteSlot: slot, blockHeight: 10 }),
          getAccountInfo: () => ({ context: { slot }, value: null }),
          getSignaturesForAddress: () =>
            listed
              .slice(listed.indexOf(params[1].before) + 1)
              .map((signature) => ({ signature, err: null })),
          getTransaction: () => {
            if (!readable || params[1].encoding === 'base64') return null;
            receipts.push(params[0]);
            return {
              meta: { err: null, preTokenBalances: [], postTokenBalances: [] },
              transaction: {
                signatures: [params[0]],
                message: { accountKeys: [channelId] },
              },
            };
          },
        };
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: answers[method]!(),
        });
      },
    );
    const observe = () =>
      batchSessionObserver({
        terms,
        paths,
        rpcUrl: 'http://127.0.0.1:9',
      }).settlement(channelId, t.signal);
    if (!readable) {
      await assert.rejects(observe(), { code: UPTO_ERROR_CODES.UNAVAILABLE });
      assert.equal(calls, 30);
    } else {
      assert.equal(await observe(), undefined);
      assert.equal(calls, 30);
      const first = receipts.splice(0);
      assert.equal(first[0], listed[0]);
      assert.equal(await observe(), undefined);
      assert.equal(receipts[0], listed[first.length]);
      assert.equal(new Set([...first, ...receipts]).size, 40);
    }
    assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
  });

void test('a close seen before is not recorded when the account can no longer be read', async (t) => {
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
  let changed = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body));
    if (changed && method === 'getAccountInfo')
      throw new Error('Synthetic account read lost');
    const response = await (changed ? later : initial).fetcher(url, init);
    if (method !== 'getTransaction') return response;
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
  const options = { terms, paths, rpcUrl: 'http://127.0.0.1:9' };
  assert.ok(await historicalSettlement(options, close.channelId, t.signal));
  assert.ok(await historicalSettlement(options, close.channelId, t.signal));
  changed = true;
  await assert.rejects(rig.buyer.reconcile(observer.settlement), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(rig.buyer.snapshot().state, SESSION_STATES.OPEN);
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
