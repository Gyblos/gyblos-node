import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  BATCH_SESSION_DEFAULTS,
  NO_SPENDING_CAP_ATOMIC,
} from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';
import {
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  createBatchSeller,
  poolSellerDeposit,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = '10000';

async function poolAllowsSellerDeposit(
  ...args: Parameters<typeof poolSellerDeposit>
) {
  return (await poolSellerDeposit(...args)).allowed;
}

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

async function fullJournalWithoutRow(t: TestContext) {
  const found = await journalWithoutRow(t, 0);
  const { state } = found.child;
  const closed = await readFile(state, 'utf8');
  const record = JSON.parse(closed);
  record.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes -
      Math.floor(BATCH_RENEWAL_STATE.generationBytes / 2) -
      Buffer.byteLength(closed),
  );
  await writeFile(state, JSON.stringify(record));
  return found;
}

void test('without a spending cap a seller with a full journal and no pool row is refused by the switching precheck too', async (t) => {
  const { fixture, sellerNodeId } = await fullJournalWithoutRow(t);
  const { a } = fixture;
  const policy = {
    version: BUYER_API.VERSION,
    policyId: 'fixture',
    network: a.terms.network,
    payer: a.terms.buyer,
    mint: a.terms.mint,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '100',
    depositAtomic: DEPOSIT,
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
  };
  const seller = {
    owner: a.terms.owner,
    nodeId: sellerNodeId,
    modelId: policy.model,
    variant: null,
    quantization: null,
    expiresAt: a.terms.expiresAt,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  };
  assert.deepEqual(
    await switchingCredit(
      { GYBLOS_HOME: join(a.root, 'multi') },
      policy,
      seller,
    ),
    { poolLimited: true, poolRefusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL },
  );
});

void test('a seller with a full journal and no pool row is refused by the precheck, as admission refuses it', async (t) => {
  const { fixture, sellerNodeId, terms } = await fullJournalWithoutRow(t);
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
