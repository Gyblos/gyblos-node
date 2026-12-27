import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_QUESTION_STATE,
  batchSessionSpent,
  finalizedKeyCharge,
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  MORE_THAN_ONE_LISTING,
  MORE_THAN_ONE_READ,
  nameChannel,
  observedRig,
  recovers,
  withdraws,
} from './support/long-history';
import { ask, recoveryOptions } from './support/recharged-channel';
import type { Rig } from './support/unsent-opening';

const DEPOSIT = 30_000;
const EARLY = 10;
const FOLDS = { maxRequests: 24, keepWhole: 12 };
const LAST = FOLDS.maxRequests + 2;

const totalAfter = (questions: number) => (questions * (questions + 1)) / 2;
const requestId = (index: number) => String(index).padStart(32, '0');

function foldSooner(t: TestContext) {
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  const { keepWhole } = BATCH_QUESTION_STATE;
  t.after(() => {
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
    Object.assign(BATCH_QUESTION_STATE, { keepWhole });
  });
  const { maxRequests: requests, keepWhole: whole } = FOLDS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: requests });
  Object.assign(BATCH_QUESTION_STATE, { keepWhole: whole });
}

async function foldedRig(t: TestContext) {
  foldSooner(t);
  const opened = await observedRig(t, String(DEPOSIT));
  const { rig } = opened;
  const { state } = rig.sellerOptions.paths;
  let early = '';
  for (let index = 1; index <= LAST; index++) {
    await ask(rig, String(index), String(index), String(index));
    if (index === EARLY) early = await readFile(state, 'utf8');
  }
  for (const path of [state, rig.buyerOptions.paths.state]) {
    const journal = JSON.parse(await readFile(path, 'utf8'));
    assert.ok(journal.folded.count > EARLY);
    assert.equal(Object.hasOwn(journal.requests, requestId(EARLY)), false);
    assert.equal(journal.cumulativeAtomic, String(totalAfter(LAST)));
  }
  return { ...opened, early };
}

function keyCharge(rig: Rig, index: number) {
  const { terms, buyerOptions } = rig;
  return finalizedKeyCharge(
    buyerOptions.paths,
    {
      requestId: requestId(index),
      executionDigest: String(index).padStart(64, '0'),
      maxAtomic: String(index),
      sellerNodeId: terms.sellerNodeId,
    },
    { payer: terms.buyer, mint: terms.mint, network: terms.network },
    terms.buyerNodeId,
    async () => assert.fail('the journal already holds the settlement'),
  );
}

async function recorded(rig: Rig, settledAfter: number) {
  const total = totalAfter(settledAfter);
  const { paths } = rig.buyerOptions;
  const stored = await inspectBatchSession(paths);
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored.settled, true);
  assert.equal(batchSessionSpent(stored), String(total));
  const { settlement } = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.equal(settlement.chargedAtomic, String(total));
  assert.equal(settlement.refundedAtomic, String(DEPOSIT - total));
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - BigInt(total),
  );
  for (const index of [1, EARLY, EARLY + 1, LAST])
    assert.equal(
      await keyCharge(rig, index),
      String(index <= settledAfter ? index : 0),
    );
}

for (const settledAfter of [LAST, EARLY])
  void test(`a close at ${settledAfter === LAST ? 'the last total' : 'the total of a folded question'} is recorded exactly from a long history and a folded journal`, async (t) => {
    const { rig, clock, channelId, early } = await foldedRig(t);
    if (settledAfter === EARLY)
      await writeFile(rig.sellerOptions.paths.state, early);
    await rig.restart();
    await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
    const closed = await rig.seller().close();
    const total = totalAfter(settledAfter);
    assert.equal(closed?.chargedAtomic, String(total));
    assert.equal(closed.refundedAtomic, String(DEPOSIT - total));
    await rig.dispose();
    await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
    await recovers(recoveryOptions(rig, clock), 3);
    await recorded(rig, settledAfter);
  });

void test('a seller with a folded journal collects its exact total when one listing cannot hold the history', async (t) => {
  const { rig, channelId } = await foldedRig(t);
  await nameChannel(rig, channelId, MORE_THAN_ONE_LISTING);
  const closed = await rig.seller().close();
  const total = totalAfter(LAST);
  assert.equal(closed?.chargedAtomic, String(total));
  assert.equal(closed.refundedAtomic, String(DEPOSIT - total));
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - BigInt(total),
  );
});

for (const times of [MORE_THAN_ONE_READ, MORE_THAN_ONE_LISTING])
  void test(`a buyer with a folded journal withdraws its exact deposit with ${times} unrelated transactions before and after`, async (t) => {
    const { rig, clock, channelId } = await foldedRig(t);
    await rig.dispose();
    const flood = () => nameChannel(rig, channelId, times);
    await flood();
    const options = await withdraws(rig, clock, flood);
    await recoverBatchBuyer(options);
    await recorded(rig, 0);
  });
