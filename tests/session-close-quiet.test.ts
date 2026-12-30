import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { topUpTransaction } from './support/channel-top-up';
import { ask, openRig } from './support/recharged-channel';

const QUIET_MS = 10 * 60 * 1000;
const DEPOSIT = '30000';
const AMOUNT = '20000';
const CHARGED = '5000';
const always = () => true;
const unused = () => assert.fail('a channel in use was chosen');

type Session = ReturnType<Awaited<ReturnType<typeof sessionRig>>['seller']>;

function closeQuiet(session: Session, starting: () => boolean = always) {
  assert.ok(session.closeQuiet);
  return session.closeQuiet(starting);
}

void test('a quiet channel that spent almost nothing is closed for its signed total and returns the exact rest', async (t) => {
  const rig = await sessionRig({ productionIdleWindows: true });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  rig.time(rig.now() + QUIET_MS - 1);
  await closeQuiet(rig.seller(), unused);
  rig.time(rig.now() + 1);
  await closeQuiet(rig.seller(), () => false);
  assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
  assert.deepEqual(rig.calls, ['deposit']);
  await closeQuiet(rig.seller());
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
  const settled = await rig.seller().close();
  assert.equal(settled.chargedAtomic, '1');
  assert.equal(settled.refundedAtomic, '999');
  await closeQuiet(rig.seller(), unused);
});

void test('a quiet channel that was never used returns its whole deposit', async (t) => {
  const rig = await sessionRig({ productionIdleWindows: true });
  t.after(rig.dispose);
  await rig.open();
  rig.time(rig.now() + QUIET_MS);
  await closeQuiet(rig.seller());
  assert.equal((await rig.seller().close()).refundedAtomic, '1000');
});

for (const [name, answered] of [
  ['a question being answered', false],
  ['an answer that is not signed yet', true],
] as const)
  void test(`${name} keeps its place however long it takes`, async (t) => {
    const rig = await sessionRig({ productionIdleWindows: true });
    t.after(rig.dispose);
    await rig.open();
    const asked = rig.request(1);
    await rig.seller().reserve(asked, rig.terms.buyerNodeId);
    if (answered) await rig.seller().finish(asked.requestId, '1');
    rig.time(rig.now() + QUIET_MS);
    await closeQuiet(rig.seller(), unused);
    assert.equal(rig.seller().snapshot().state, SESSION_STATES.OPEN);
    assert.deepEqual(rig.calls, ['deposit']);
  });

void test('a question that arrives first keeps the channel, and one that arrives later is refused without a charge', async (t) => {
  const rig = await sessionRig({ productionIdleWindows: true });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '1');
  rig.time(rig.now() + QUIET_MS);
  assert.equal(await rig.seller().tick(), undefined);
  const first = rig.seller().reserve(rig.request(2), rig.terms.buyerNodeId);
  await closeQuiet(rig.seller(), unused);
  await first;
  await rig.seller().releaseUnbilled!(rig.request(2).requestId);
  rig.time(rig.now() + QUIET_MS);
  const closing = closeQuiet(rig.seller());
  await assert.rejects(
    rig.seller().reserve(rig.request(3), rig.terms.buyerNodeId),
    { code: SESSION_CODES.CLOSED },
  );
  await closing;
  assert.equal((await rig.seller().close()).chargedAtomic, '1');
});

void test('a recharge that is running or in doubt keeps its channel until it can no longer land', async (t) => {
  const { rig, clock } = await openRig(t, DEPOSIT);
  await ask(rig, CHARGED, DEPOSIT);
  const arrived = batchDeferred<void>();
  const read = batchDeferred<void>();
  const chainDeposit = rig.sellerOptions.chainDeposit!;
  rig.sellerOptions.chainDeposit = async (channelId) => {
    arrived.resolve();
    await read.promise;
    return chainDeposit(channelId);
  };
  await rig.restart();
  const transaction = await topUpTransaction(rig, AMOUNT);
  const { channelId } = rig.buyer.snapshot();
  const recharge = rig.seller().topUp!(
    { channelId, depositAtomic: DEPOSIT, amountAtomic: AMOUNT, transaction },
    rig.terms.buyerNodeId,
  );
  await arrived.promise;
  clock.now += QUIET_MS;
  await closeQuiet(rig.seller(), unused);
  read.resolve();
  await recharge;
  await rig.seller().dispose();
  const { state } = rig.sellerOptions.paths;
  const journal = JSON.parse(await readFile(state, 'utf8'));
  journal.topUps.sentAt = clock.now + QUIET_MS;
  journal.pending[`batch:topup:${rig.terms.network}:AAAA`] = '1'.repeat(64);
  await writeFile(state, JSON.stringify(journal));
  await rig.restart();
  clock.now += QUIET_MS + BATCH_SESSION_DEFAULTS.topUpExpiryMs - 1;
  await closeQuiet(rig.seller(), unused);
  clock.now += 1;
  await closeQuiet(rig.seller());
  const settled = await rig.seller().close();
  assert.equal(settled.chargedAtomic, CHARGED);
  assert.equal(
    settled.refundedAtomic,
    String(BigInt(DEPOSIT) + BigInt(AMOUNT) - BigInt(CHARGED)),
  );
});
