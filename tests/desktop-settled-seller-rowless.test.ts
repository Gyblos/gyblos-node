import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  createBatchSeller,
  poolAllowsSellerDeposit,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = '10000';

async function journalWithoutRow(t: TestContext, renewals: number) {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  const { a } = fixture;
  const { sellerNodeId } = a.terms;
  const child = batchPoolChannelPaths(fixture.paths, sellerNodeId);
  const observe = async (channelId: string) => {
    const found = await a.sellerOptions.observe(channelId);
    return found?.channelId === channelId ? found : undefined;
  };
  let terms = { ...a.terms, expiresAt: a.now() + 1000 };
  await a.seller().dispose();
  for (let index = 0; index <= renewals; index++) {
    const buyer = await createBatchBuyer({
      ...a.buyerOptions,
      terms,
      paths: child,
    });
    const seller = await createBatchSeller({
      ...a.sellerOptions,
      terms,
      observe,
    });
    await seller.open(await buyer.open());
    const settlement = await seller.close();
    await buyer.reconcile(observe);
    await buyer.dispose();
    await seller.dispose();
    if (index === renewals) break;
    const next = { ...terms, expiresAt: terms.expiresAt + 1 };
    await renewBatchSession({
      paths: child,
      expectedChannelId: settlement.channelId,
      terms: next,
      now: a.now,
      observe,
    });
    await renewBatchSession({
      paths: a.sellerOptions.paths,
      expectedChannelId: settlement.channelId,
      terms: next,
      now: a.now,
      observe,
    });
    terms = next;
  }
  return { fixture, child, sellerNodeId, terms };
}

void test('a seller with a full journal and no pool row is refused by the precheck, as admission refuses it', async (t) => {
  const { fixture, sellerNodeId, terms } = await journalWithoutRow(
    t,
    BATCH_RENEWAL_STATE.maxHistory,
  );
  const host = createBuyerSessionPool(fixture.options);
  t.after(() => host.close());
  const offer = await batchOfferFixture(terms, fixture.a.owner, fixture.a.now);
  const quote = await offer.quote(1, { expiresAt: terms.expiresAt + 1000 });
  await assert.rejects(host.execute(quote, offer.input, t.signal), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});

void test('a seller with an open channel and no pool row is refused by the precheck, as admission refuses it', async (t) => {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  const { b } = fixture;
  const { sellerNodeId } = b.terms;
  const child = batchPoolChannelPaths(fixture.paths, sellerNodeId);
  const buyer = await createBatchBuyer({ ...b.buyerOptions, paths: child });
  await b.seller().open(await buyer.open());
  await buyer.dispose();
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});

void test('a seller with one settled generation and no pool row is still allowed a new deposit', async (t) => {
  const { fixture, sellerNodeId } = await journalWithoutRow(t, 0);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    true,
  );
});
