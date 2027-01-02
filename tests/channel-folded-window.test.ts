import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  acceptedRequestCharge,
  BATCH_QUESTION_STATE,
  createBatchBuyer,
  finalizedRequestCharge,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';
import { writePrivateFile } from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function setup(
  t: TestContext,
  keep: number = BATCH_QUESTION_STATE.keepWhole,
) {
  const rig = await sessionRig({ maxInFlight: 2 });
  t.after(rig.dispose);
  const { keepWhole } = BATCH_QUESTION_STATE;
  t.after(() => {
    Object.assign(BATCH_QUESTION_STATE, { keepWhole });
  });
  Object.assign(BATCH_QUESTION_STATE, { keepWhole: keep });
  const { buyer } = rig;
  const seller = rig.seller();
  const peer = rig.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const a = rig.request(1, '600');
  const b = rig.request(2, '400');
  for (const row of [a, b]) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  async function accept(intent: SessionBlockIntent) {
    await seller.checkpoint(intent);
    const voucher = await buyer.approveBlock(intent, intent.bill.chargedAtomic);
    await seller.acceptBlock(intent, voucher, peer);
    await buyer.acknowledgeBlock(intent);
    assert.deepEqual(seller.snapshot(), buyer.snapshot());
  }
  await accept(blockIntent(a, 0, '20'));
  await accept(blockIntent(b, 0, '30', true, '20'));
  await accept(blockIntent(a, 1, '60', true, '30'));
  return { buyer, seller, peer, a, b, accept, rig };
}
function reviewWindow({ buyer, rig }: Awaited<ReturnType<typeof setup>>) {
  const { terms, buyerOptions } = rig;
  const policy = {
    version: BUYER_API.VERSION,
    policyId: '1'.repeat(32),
    model: 'synthetic',
    maxTokens: 10,
    payer: terms.buyer,
    network: terms.network,
    mint: terms.mint,
    maxAtomic: '100000',
  };
  const channelId = buyer.snapshot().channelId;
  const reference = (requestId: string, baseAtomic = '0') => ({
    channelId,
    sellerNodeId: terms.sellerNodeId,
    requestId,
    baseAtomic,
  });
  const { paths } = buyerOptions;
  return {
    review: (id: string, base?: string) =>
      acceptedRequestCharge(paths, reference(id, base), policy),
    final: (id: string, base?: string) =>
      finalizedRequestCharge(paths, '', reference(id, base), policy),
  };
}

void test('F05 folded interleaved requests retain the reservation base and the signed terminal total', async (t) => {
  const window = await setup(t);
  const { buyer, seller, a, b, accept, peer, rig } = window;
  const { review, final } = reviewWindow(window);
  const readBoth = () =>
    Promise.all([review(a.requestId), review(b.requestId)]);
  const expected = [
    { chargedAtomic: '60', cumulativeAtomic: '90', depositAtomic: '1000' },
    { chargedAtomic: '30', cumulativeAtomic: '50', depositAtomic: '1000' },
  ];
  assert.deepEqual(await readBoth(), expected);
  for (let index = 0; index < BATCH_QUESTION_STATE.keepWhole; index++) {
    const row = rig.request(index + 3, '1');
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
    await accept(blockIntent(row, 0, '1', true, String(index + 90)));
  }
  assert.equal(buyer.acceptedBill?.(b.requestId), undefined);
  assert.equal(buyer.acceptedBill?.(a.requestId), undefined);
  assert.deepEqual(await readBoth(), expected);
  assert.equal(await review(a.requestId, '30'), undefined);
  assert.equal(await review(b.requestId, '20'), undefined);
  const settled = await seller.close();
  assert.equal(
    settled.chargedAtomic,
    String(90 + BATCH_QUESTION_STATE.keepWhole),
  );
  assert.equal(
    settled.refundedAtomic,
    String(910 - BATCH_QUESTION_STATE.keepWhole),
  );
  const { paths } = rig.buyerOptions;
  const observe = (id: string) => rig.observeAt(paths, id);
  await buyer.reconcile(observe);
  const verifyClosed = async () => {
    const { transaction } = settled;
    assert.deepEqual(await final(a.requestId), {
      chargeAtomic: '60',
      transaction,
    });
    assert.deepEqual(await final(b.requestId), {
      chargeAtomic: '30',
      transaction,
    });
    assert.equal(await final(a.requestId, '30'), undefined);
    assert.equal(await final(b.requestId, '20'), undefined);
  };
  await verifyClosed();
  await buyer.dispose();
  await renewBatchSession({
    paths,
    expectedChannelId: settled.channelId,
    terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    now: rig.now,
    awaited: () => [a.requestId, b.requestId],
    observe,
  });
  await verifyClosed();
});

function editedPoints(text: string, points?: string) {
  const journal: unknown = JSON.parse(text);
  assert.ok(journal && typeof journal === 'object' && 'folded' in journal);
  const { folded } = journal;
  assert.ok(folded && typeof folded === 'object');
  const entries = Object.entries(folded).filter(([key]) => key !== 'points');
  if (points !== undefined) entries.push(['points', points]);
  return JSON.stringify({ ...journal, folded: Object.fromEntries(entries) });
}

void test('F05 legacy concurrent folds have no recoverable signed total and do not manufacture a sequential one', async (t) => {
  const window = await setup(t, 1);
  const { buyer, seller, a, b, rig } = window;
  const { review } = reviewWindow(window);
  await buyer.dispose();
  await seller.dispose();
  const { state } = rig.buyerOptions.paths;
  const saved = await readFile(state, 'utf8');
  for (const malformed of [
    Buffer.alloc(1),
    Buffer.alloc(16),
    Buffer.alloc(32),
  ]) {
    await writePrivateFile(
      state,
      editedPoints(saved, malformed.toString('base64')),
      BATCH_SESSION_DEFAULTS.stateBytes,
    );
    await assert.rejects(review(b.requestId), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  }
  await writePrivateFile(
    state,
    editedPoints(saved),
    BATCH_SESSION_DEFAULTS.stateBytes,
  );
  assert.equal(await review(b.requestId), undefined);
  assert.equal((await review(a.requestId))?.cumulativeAtomic, '90');
  const reopened = await createBatchBuyer({
    ...rig.buyerOptions,
    maxInFlight: 2,
  });
  t.after(() => reopened.dispose());
  assert.equal(reopened.snapshot().cumulativeAtomic, '90');
  await assert.rejects(reopened.beginBlocks(b), {
    code: SESSION_CODES.BINDING,
  });
});

void test('F05 optional folded totals give up space before live reservations or required replay rows', async (t) => {
  const window = await setup(t, 1);
  const { buyer, seller, b, accept, peer, rig } = window;
  for (let index = 0; index < 14; index++) {
    const row = rig.request(index + 3, '1');
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
    await accept(blockIntent(row, 0, '1', true, String(90 + index)));
  }
  const { review } = reviewWindow(window);
  assert.equal((await review(b.requestId))?.cumulativeAtomic, '50');
  const { state } = rig.buyerOptions.paths;
  const { stateBytes } = BATCH_SESSION_DEFAULTS;
  const extra = rig.request(17, '1');
  await buyer.beginBlocks(extra);
  await seller.reserveBlocks(extra, peer);
  const intent = blockIntent(extra, 0, '1', true, '104');
  await seller.checkpoint(intent);
  const budget = (await readFile(state)).length + 390;
  let voucher;
  try {
    Object.assign(BATCH_SESSION_DEFAULTS, { stateBytes: budget });
    voucher = await buyer.approveBlock(intent, '1');
    assert.ok((await readFile(state)).length <= budget);
  } finally {
    Object.assign(BATCH_SESSION_DEFAULTS, { stateBytes });
  }
  assert.equal(await review(b.requestId), undefined);
  assert.equal(
    (await review(rig.request(15).requestId, '102'))?.cumulativeAtomic,
    '103',
  );
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  await assert.rejects(buyer.beginBlocks(b), { code: SESSION_CODES.BINDING });
  assert.equal((await seller.close()).chargedAtomic, '105');
});
