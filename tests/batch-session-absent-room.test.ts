import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_QUESTION_STATE,
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';

type Rig = Awaited<ReturnType<typeof batchAbsenceRig>>;
const OPENINGS = 3;

function smallHistory(t: TestContext) {
  const { maxHistory, keepAbsent } = BATCH_RENEWAL_STATE;
  Object.assign(BATCH_RENEWAL_STATE, { maxHistory: OPENINGS, keepAbsent: 1 });
  t.after(() => Object.assign(BATCH_RENEWAL_STATE, { maxHistory, keepAbsent }));
}
const termsAt = (rig: Rig, at: number) => ({
  ...rig.financial.terms,
  expiresAt: rig.financial.terms.expiresAt + at * 1000,
});
function buyerAt(rig: Rig, at: number) {
  const { vm } = rig.financial;
  return createBatchBuyer({
    terms: termsAt(rig, at),
    paths: rig.options.paths.legacy,
    payer: vm.payer,
    now: rig.options.now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
  });
}
async function replace(rig: Rig, at: number) {
  const terms = termsAt(rig, at);
  const pool = await openBatchBuyerPool({
    paths: rig.options.paths,
    totalDepositAtomic: terms.depositAtomic,
    now: rig.options.now,
    backend: async () =>
      openBatchBuyerBackend({
        ...rig.options,
        paths: rig.options.paths.legacy,
        payer: rig.financial.vm.payer,
      }),
  });
  try {
    await pool.resolve(terms.sellerNodeId);
    await pool.allocate(terms);
  } finally {
    await pool.dispose();
  }
}
const kept = async (rig: Rig): Promise<string[]> =>
  (await rig.read()).history.map(
    (entry: { channelId: string }) => entry.channelId,
  );

async function fullOfAbsences(t: TestContext) {
  smallHistory(t);
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  const honest = rig.options.rpc;
  const context = () => ({ slot: rig.financial.vm.slot() });
  const channels: string[] = [];
  for (let at = 0; ; at++) {
    channels.push((await rig.read()).channelId);
    rig.financial.vm.expire();
    rig.patch({
      getSignaturesForAddress: () => ({ send: async () => [] }),
      getTransaction: () => ({ send: async () => null }),
      getAccountInfo: () => ({
        send: async () => ({ context: context(), value: null }),
      }),
      isBlockhashValid: () => ({
        send: async () => ({ context: context(), value: false }),
      }),
    });
    await rig.recover();
    rig.options.rpc = honest;
    if (at === OPENINGS) return { rig, channels };
    await replace(rig, at + 1);
    const buyer = await buyerAt(rig, at + 1);
    await buyer.open();
    await buyer.dispose();
  }
}

void test('making room forgets an opening only after the chain says again that its channel does not exist', async (t) => {
  const { rig, channels } = await fullOfAbsences(t);
  assert.deepEqual(await kept(rig), channels.slice(0, OPENINGS));
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.renewalLimitReached, undefined);
  await replace(rig, OPENINGS + 1);
  assert.deepEqual(await kept(rig), [channels[0], ...channels.slice(2)]);
  const results = await recoverBatchPool({
    ...rig.options,
    payer: rig.financial.vm.payer,
  });
  const funded = results.find((row) => row.channelId === channels[0]);
  assert.ok(funded, 'the funded channel can still be recovered');
  assert.equal(funded.failure, null);
});

const UNUSABLE = {
  'cannot be asked about it': async () => {
    throw new Error('rate limited');
  },
  'answers from before the first look': async () => ({
    context: { slot: 0n },
    value: null,
  }),
};
for (const [title, send] of Object.entries(UNUSABLE))
  void test(`an opening is kept when the chain ${title}`, async (t) => {
    const { rig } = await fullOfAbsences(t);
    const before = await rig.read();
    rig.patch({ getAccountInfo: () => ({ send }) });
    await assert.rejects(replace(rig, OPENINGS + 1));
    assert.deepEqual(await rig.read(), before);
  });

void test('a question makes room without forgetting any opening', async (t) => {
  const { rig, channels } = await fullOfAbsences(t);
  await replace(rig, OPENINGS + 1);
  const before = await kept(rig);
  assert.equal(before.length, channels.length - 1);
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  const { keepReleased } = BATCH_QUESTION_STATE;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: 1 });
  Object.assign(BATCH_QUESTION_STATE, { keepReleased: 0 });
  t.after(() => {
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
    Object.assign(BATCH_QUESTION_STATE, { keepReleased });
  });
  const buyer = await buyerAt(rig, OPENINGS + 1);
  t.after(() => buyer.dispose());
  await buyer.open();
  const { channelId } = buyer.snapshot();
  for (const id of ['a', 'b', 'c']) {
    const request = {
      requestId: id.repeat(32),
      requestDigest: id.repeat(64),
      maxAtomic: '10',
    };
    await buyer.begin(request);
    await buyer.releaseDeclined?.(channelId, request, true);
  }
  assert.deepEqual(await kept(rig), before);
});
