import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  inspectBatchSession,
  recoverBatchBuyer,
  WITHDRAW_PHASES,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { payOutWhileOpen, topUpChannel } from './support/channel-top-up';
import {
  ask,
  emptiedRig,
  openRig,
  rechargedRig,
  recoveryOptions,
  TOP_UP,
  withdrawRecharge,
} from './support/recharged-channel';
import { withRpc } from './support/unsent-opening';

const TOTAL = '1800';

void test('a buyer withdraws the initial deposit and the recharge while the seller is offline', async (t) => {
  const { rig, clock } = await rechargedRig(t);
  await rig.dispose();
  const options = recoveryOptions(rig, clock);
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.equal(settled?.settlement?.chargedAtomic, '0');
  assert.equal(settled.settlement.refundedAtomic, TOTAL);
  assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
});

void test('a payout the seller took before the close is not left out of the recorded charge', async (t) => {
  const { rig, clock } = await rechargedRig(t);
  await ask(rig, '700');
  await payOutWhileOpen(rig);
  const paid =
    rig.before.seller +
    BigInt(settlementShares('700', rig.terms.protocolFeeBps).sellerAtomic);
  assert.equal(await rig.vm.balance(rig.terms.payTo), paid);
  await rig.dispose();
  const options = recoveryOptions(rig, clock);
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.equal(settled?.settlement?.chargedAtomic, '700');
  assert.equal(settled.settlement.refundedAtomic, '1100');
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 700n,
    'the withdrawal still returns the unspent money',
  );
});

void test('a scan saved by an earlier release past a payout does not hide it', async (t) => {
  const { rig, clock, channelId } = await rechargedRig(t);
  await ask(rig, '700');
  await payOutWhileOpen(rig);
  await rig.dispose();
  const options = recoveryOptions(rig, clock);
  const [payout] = rig.vm.history.signatures(channelId);
  const openingTransaction = rig.vm.history
    .signatures(channelId, undefined, 100)
    .filter((entry) => entry.err === null)
    .at(-1)?.signature;
  assert.ok(payout && openingTransaction && options.paths.scan);
  await writeFile(
    options.paths.scan,
    JSON.stringify({
      version: 1,
      channelId,
      terms: canonicalJson(rig.terms),
      scannedThrough: payout.signature,
      openingTransaction,
    }),
    { mode: 0o600 },
  );
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.equal(settled?.settlement?.chargedAtomic, '700');
  assert.equal(settled.settlement.refundedAtomic, '1100');
});

void test('a buyer withdraws a recharge made after the seller took the whole first deposit', async (t) => {
  const { rig, clock } = await emptiedRig(t);
  await topUpChannel(rig, TOP_UP);
  const spent = rig.before.buyer - 10_000n;
  assert.equal(await rig.vm.balance(rig.terms.buyer), spent - BigInt(TOP_UP));
  await withdrawRecharge(rig, clock);
  assert.equal(await rig.vm.balance(rig.terms.buyer), spent);
  const stored = await inspectBatchSession(recoveryOptions(rig, clock).paths);
  assert.equal(stored?.settlementChargeAtomic, '10000');
  assert.equal(stored.settlementRefundAtomic, TOP_UP);
});

void test('a buyer withdraws a recharge made after the journal recorded the close', async (t) => {
  const { rig, clock } = await emptiedRig(t);
  const options = recoveryOptions(rig, clock);
  const journal = JSON.parse(await readFile(options.paths.state, 'utf8'));
  journal.state = SESSION_STATES.CLOSED;
  journal.settlement = {
    channelId: journal.channelId,
    chargedAtomic: '10000',
    refundedAtomic: '0',
    transaction: 'recorded by an earlier release',
  };
  await writeFile(options.paths.state, JSON.stringify(journal));
  await topUpChannel(rig, TOP_UP);
  await withdrawRecharge(rig, clock);
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 10_000n,
  );
  assert.equal(
    (await inspectBatchSession(options.paths))?.settlementRefundAtomic,
    TOP_UP,
  );
});

void test('a recharged channel that its owner withdraws keeps the mark of the owner', async (t) => {
  const { rig, clock } = await rechargedRig(t);
  await ask(rig, '700');
  await rig.dispose();
  const options = { ...recoveryOptions(rig, clock), byOwner: true as const };
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  const marked = async () =>
    (await inspectBatchSession(options.paths))?.closedByOwner;
  assert.equal(await marked(), true);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.equal(settled?.settlement?.refundedAtomic, TOTAL);
  assert.equal(await marked(), true);
});

void test('a failed status read is not reported as an unverified close', async (t) => {
  const { rig, clock } = await emptiedRig(t);
  await topUpChannel(rig, TOP_UP);
  const options = recoveryOptions(rig, clock);
  const rpc = withRpc(options.rpc, {
    getAccountInfo: () => ({
      send: async () => {
        throw new Error('offline');
      },
    }),
  });
  await assert.rejects(recoverBatchBuyer({ ...options, rpc }), {
    code: SESSION_CODES.UNAVAILABLE,
    phase: WITHDRAW_PHASES.OBSERVATION,
  });
  assert.equal(
    (await inspectBatchSession(options.paths))?.snapshot.state,
    SESSION_STATES.OPEN,
  );
});

void test('a closed channel with an unreadable later receipt still records its close', async (t) => {
  const { rig, clock } = await openRig(t);
  await ask(rig, '700');
  await rig.seller().close();
  await rig.dispose();
  const options = recoveryOptions(rig, clock);
  const later = '1'.repeat(64);
  const { rpc } = options;
  const unreadable = withRpc(rpc, {
    getSignaturesForAddress: (
      ...args: Parameters<typeof rpc.getSignaturesForAddress>
    ) => ({
      send: async () => {
        const found = await rpc.getSignaturesForAddress(...args).send();
        const [last] = found;
        return last ? [{ ...last, signature: later }, ...found] : found;
      },
    }),
    getTransaction: (...args: Parameters<typeof rpc.getTransaction>) => ({
      send: async () =>
        args[0] === later ? null : rpc.getTransaction(...args).send(),
    }),
  });
  const closed = await recoverBatchBuyer({ ...options, rpc: unreadable });
  assert.equal(closed?.settlement?.chargedAtomic, '700');
  assert.equal(
    (await inspectBatchSession(options.paths))?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
});
