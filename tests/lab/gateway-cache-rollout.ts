import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { batchSessionObserver } from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { current, sourcePeer } from '../support/channel-beta';
import { validatorPeers } from './offer-validator-local';

const candidate = {
  ...current,
  createSellerBatchSession,
  batchSessionObserver,
};
type Peer = typeof candidate;
type Fixture = Awaited<ReturnType<typeof validatorPeers>>;
type Offers = Awaited<ReturnType<typeof batchOfferFixture>>;
const extra =
  "export { createSellerBatchSession } from '@gyblos/node/batch-seller';" +
  "export { batchSessionObserver } from '@gyblos/payments-upto/batch-session';";
const tariffs = [
  { quoted: false, discount: false, amount: 40 },
  { quoted: true, discount: false, amount: 40 },
  { quoted: true, discount: true, amount: 34 },
] as const;

async function exchange(
  f: Fixture,
  offers: Offers,
  client: Peer,
  server: Peer,
  state: { id?: string; amount: number; requests: number },
  signal: AbortSignal,
  closing: boolean,
) {
  await using stack = new AsyncDisposableStack();
  const { terms, buyerOptions } = f;
  const sellerOptions = f.sellerFor(server.batchSessionObserver);
  const observer = f.observerFor(client.batchSessionObserver, 'buyer');
  const observe = (id: string) => observer.settlement(id);
  const wallet = await client.createBatchBuyer(buyerOptions);
  stack.defer(() => wallet.dispose());
  const merchant = await server.createBatchSeller(sellerOptions);
  stack.defer(() => merchant.dispose());
  if (state.id === undefined) {
    await merchant.open(await wallet.open());
    const id = wallet.snapshot().channelId;
    assert.ok(id);
    state.id = id;
  }
  await f.checkDeposit();
  const verify = () => {
    const snapshot = wallet.snapshot();
    assert.equal(snapshot.channelId, state.id);
    assert.equal(snapshot.reservedAtomic, '0');
    assert.equal(snapshot.cumulativeAtomic, String(state.amount));
    assert.deepEqual(merchant.snapshot(), snapshot);
  };
  verify();
  const service = server.createSellerBatchSession({
    session: merchant,
    terms,
    now: Date.now,
    offers: () => [offers.live],
  });
  const approvals: {
    id: string;
    amount: string;
    cumulative: string;
    voucher: string;
  }[] = [];
  const wire = await batchLoopback(
    {
      async exchange(...args) {
        const output = await service.exchange(...args);
        const [request] = args;
        if (request.method === BATCH_METHODS.APPROVE) {
          const { bill, voucher } = request.params;
          approvals.push({
            id: bill.requestId,
            amount: bill.chargedAtomic,
            cumulative: bill.cumulativeAtomic,
            voucher: voucher.maxClaimableAmount,
          });
        }
        return output;
      },
    },
    terms,
  );
  stack.defer(() => wire.close());
  const buyer = client.createBuyerBatchSession({
    ...wire,
    terms,
    buyer: wallet,
    now: Date.now,
    meter: offers.meter,
    unresolved: async () => false,
    observe,
    verify: async (signed) => {
      await client.verifyOfferV2(signed, {
        owner: terms.owner,
        nodeId: terms.sellerNodeId,
        now: Date.now(),
      });
    },
  });
  stack.defer(async () => {
    await buyer.disconnect();
    await buyer.settled();
  });
  for (const { quoted, discount, amount } of tariffs) {
    const prices = {
      inputAtomicPerMtok: '8000000',
      outputAtomicPerMtok: '8000000',
      ...(discount && { cachedInputAtomicPerMtok: '2000000' }),
    };
    const quote = await offers.quote(++state.requests, {
      prices,
      ...(quoted && { options: [CACHE_USAGE_OPTION] }),
    });
    for (const peer of new Set([client, server])) {
      const checked = await peer.verifyOfferV2(quote, {
        owner: terms.owner,
        nodeId: terms.sellerNodeId,
        now: Date.now(),
      });
      assert.deepEqual(checked.prices, prices);
      assert.equal(
        checked.options?.includes(CACHE_USAGE_OPTION) ?? false,
        quoted,
      );
    }
    const result = await buyer.execute(quote, offers.input, signal);
    await buyer.settled();
    assert.deepEqual(result.usage, {
      inputTokens: 2,
      outputTokens: 3,
      ...(quoted && { cachedInputTokens: 1 }),
    });
    state.amount += amount;
    assert.deepEqual(approvals.splice(0), [
      {
        id: quote.offer.requestId,
        amount: String(amount),
        cumulative: String(state.amount),
        voucher: String(state.amount),
      },
    ]);
    verify();
  }
  if (closing) {
    const settlement = await merchant.close();
    assert.equal(settlement.channelId, state.id);
    assert.equal(settlement.chargedAtomic, '1140');
    assert.equal(settlement.refundedAtomic, '998860');
    assert.deepEqual(await wallet.reconcile(observe), settlement);
  }
}

void test(
  'all mixed release peers preserve one local deposit across cache tariffs, restarts and rollback',
  { timeout: 240000 },
  async (t) => {
    const a = await sourcePeer('beta21', candidate, extra);
    const b = await sourcePeer('beta22', candidate, extra);
    const c = candidate;
    const pairs = [
      [a, a],
      [c, a],
      [c, c],
      [c, b],
      [a, b],
      [b, b],
      [b, c],
      [a, c],
      [b, a],
      [a, a],
    ] as const;
    assert.equal(
      new Set(
        pairs.map(([x, y]) => [a, b, c].indexOf(x) * 3 + [a, b, c].indexOf(y)),
      ).size,
      9,
    );
    const f = await validatorPeers(t, '12'.repeat(32), '34'.repeat(32));
    let observedAt = Date.now();
    const offers = await batchOfferFixture(f.terms, f.owner, () => observedAt);
    offers.generate(async () => ({
      text: 'ok!',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        cachedInputTokens: 1,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    }));
    const state = { amount: 0, requests: 0 };
    for (const [index, [client, server]] of pairs.entries()) {
      observedAt = Date.now();
      const closing = index === pairs.length - 1;
      await exchange(f, offers, client, server, state, t.signal, closing);
      if (closing) break;
      for (const peer of [a, b, c]) {
        for (const paths of [f.buyerOptions.paths, f.sellerPaths]) {
          const stored = await peer.inspectBatchSession(paths);
          assert.ok(stored);
          assert.equal(stored.pending, false);
          assert.equal(stored.blockWindow, undefined);
          assert.equal(stored.snapshot.reservedAtomic, '0');
          assert.equal(stored.snapshot.cumulativeAtomic, String(state.amount));
          assert.deepEqual(stored.terms, f.terms);
        }
      }
    }
    assert.equal(offers.generations(), 30);
    assert.equal(state.requests, 30);
    assert.equal(state.amount, 1140);
  },
);
