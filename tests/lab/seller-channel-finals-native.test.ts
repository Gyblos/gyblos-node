import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';
import {
  requestCloseInstruction,
  UPTO_CHANNEL_ACCOUNT,
} from 'x402-upto-metered';

import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_STATES,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

const DEPOSIT = 1000n;
const SIGNED = 40n;
const CHECKS = 20;
const EXPIRED_WINDOWS = 12;
const STATUS_AT = 3;
const FAR_SLOTS = 5_000_000n;

const { SEALED, DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;

type Rig = Awaited<ReturnType<typeof activityRig>>;
interface Case {
  used: boolean;
  old: boolean;
}

const cases = [true, false].flatMap((used) =>
  [true, false].map((old) => ({
    used,
    old,
    name: `${used ? 'a used' : 'an unused'} channel ${old ? 'whose account is deleted' : 'whose account stays'}`,
  })),
);

async function started(t: TestContext, { used, old }: Case) {
  const rig = await activityRig(t);
  if (used) await rig.serve(1);
  if (old) wait(rig);
  return rig;
}

function wait(rig: Rig) {
  for (let index = 0; index < EXPIRED_WINDOWS; index++) rig.vm.expire();
}

async function settleTo(rig: Rig, total: bigint) {
  const { channelId } = rig;
  const terms = { channelId, maxClaimableAmount: total, expiresAt: 0 };
  const { signature } = await signBatchVoucher(rig.vm.payer, terms);
  await rig.activity.settle({
    ...terms,
    maxClaimableAmount: String(total),
    signature,
  });
}

async function buyerLeaves(rig: Rig) {
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
}

async function closesWith(
  rig: Rig,
  charged: bigint,
  refunded: bigint | null,
  closed?: SessionSettlement,
) {
  const settled = closed ?? (await rig.poll(CHECKS))?.settled;
  assert.equal(settled?.chargedAtomic, String(charged));
  assert.equal(
    settled.refundedAtomic,
    refunded === null ? null : String(refunded),
  );
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
  const stored = await inspectBatchSession(rig.paths.seller);
  assert.equal(stored?.settled, true);
  assert.equal(stored.recoverable, false);
  assert.equal(
    await rig.vm.balance(rig.terms.payTo),
    BigInt(
      settlementShares(String(charged), rig.terms.protocolFeeBps).sellerAtomic,
    ),
  );
}

async function paidOut(rig: Rig, deleted: boolean) {
  const { signer, network } = rig.vm;
  const found = await signer.getAccountInfo?.(rig.channelId, network);
  if (deleted) {
    assert.equal(found, null);
    return;
  }
  const [encoded] = [found?.data ?? ''].flat();
  const status = Buffer.from(encoded ?? '', 'base64')[STATUS_AT];
  assert.equal(status, DISTRIBUTED);
}

for (const { name, ...given } of cases)
  for (const total of [SIGNED + 1n, DEPOSIT])
    for (const by of ['the seller', 'the buyer'] as const)
      void test(`${name} settled to ${total} and closed by ${by} is recorded with that charge`, async (t) => {
        const rig = await started(t, given);
        await settleTo(rig, total);
        if (by === 'the buyer') {
          await buyerLeaves(rig);
          await rig.vm.send([
            rig.activity.seal(),
            await rig.activity.distribute(),
          ]);
        }
        const closed =
          by === 'the seller' ? await rig.seller.close() : undefined;
        await closesWith(rig, total, DEPOSIT - total, closed);
      });

for (const { name, ...given } of cases)
  for (const total of [0n, SIGNED, SIGNED + 1n, DEPOSIT])
    for (const refund of total < DEPOSIT
      ? (['left', 'taken'] as const)
      : (['left'] as const))
      void test(`${name} settled to ${total} and sealed with its refund ${refund} is closed by the seller`, async (t) => {
        const rig = await started(t, given);
        const held = await rig.vm.balance(rig.terms.buyer);
        if (total > 0n) await settleTo(rig, total);
        await buyerLeaves(rig);
        await rig.vm.send([rig.activity.seal()]);
        if (refund === 'taken') await rig.activity.takeRefund();
        const returned = DEPOSIT - total;
        await closesWith(
          rig,
          total,
          refund === 'taken' && returned > 0n ? null : returned,
        );
        assert.equal(await rig.vm.balance(rig.terms.buyer), held + returned);
        if (total <= (given.used ? SIGNED : 0n))
          assert.equal((await rig.withdraw(3))?.chargedAtomic, String(total));
      });

for (const { name, ...given } of cases)
  void test(`${name} that the buyer left closing is finished by the seller`, async (t) => {
    const rig = await started(t, given);
    const held = await rig.vm.balance(rig.terms.buyer);
    await buyerLeaves(rig);
    await closesWith(rig, 0n, DEPOSIT);
    assert.equal(await rig.vm.balance(rig.terms.buyer), held + DEPOSIT);
  });

for (const { name, ...given } of cases)
  for (const sealed of [true, false])
    void test(`${name} ${sealed ? 'sealed' : 'left closing'} by a buyer without a token account leaves no rent behind`, async (t) => {
      const rig = await started(t, given);
      await buyerLeaves(rig);
      if (sealed) await rig.vm.send([rig.activity.seal()]);
      await rig.activity.closeBuyerAccount();
      await closesWith(rig, 0n, null);
      await paidOut(rig, given.old);
    });

void test('one failed simulation near the end of the grace period does not lose the signed total', async (t) => {
  const rig = await started(t, { used: true, old: false });
  const { mock } = t.mock.method(
    rig.vm.signer,
    'simulateTransaction',
    async () => {
      throw new Error('Synthetic network failure');
    },
    { times: 1 },
  );
  const seller = await rig.sellerReturns();
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS - 100);
  await assert.rejects(seller.tick());
  assert.equal(mock.callCount(), 1);
  rig.advance(15);
  const closed = await seller.tick();
  assert.equal(closed?.chargedAtomic, String(SIGNED));
  assert.equal(closed.refundedAtomic, String(DEPOSIT - SIGNED));
});

for (const { ahead, away } of [
  { ahead: 1_000, away: 0 },
  { ahead: 300, away: 700 },
])
  void test(`a seller whose clock is ${ahead} s fast and returns ${away} s into the grace period collects its signed total`, async (t) => {
    const rig = await started(t, { used: true, old: false });
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    const requested = Math.floor(Date.now() / 1000);
    rig.advance(away + ahead);
    rig.vm.time(requested + away);
    const closed = await rig.seller.tick().catch(() => undefined);
    rig.advance(GRACE_SECONDS);
    await closesWith(rig, SIGNED, DEPOSIT - SIGNED, closed);
  });

void test('a seller that once reads an open channel as sealed still collects its signed total', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.chain.snapshotAccount(rig.channelId);
  rig.chain.patchAccountData(rig.channelId, (data) => {
    data[STATUS_AT] = SEALED;
  });
  rig.chain.freezeAccount(rig.channelId);
  await rig.poll(1);
  rig.chain.unfreezeAccount(rig.channelId);
  await closesWith(rig, SIGNED, DEPOSIT - SIGNED);
});

void test('one false height does not keep a deleted channel closing for good', async (t) => {
  const rig = await started(t, { used: true, old: true });
  await buyerLeaves(rig);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  rig.chain.missingTransactions(true);
  const { rpc } = rig.chain;
  const { getAccountInfo } = rpc;
  const ahead = [
    t.mock.method(rpc, 'getEpochInfo', () => ({
      send: async () => ({
        absoluteSlot: rig.vm.slot() + FAR_SLOTS,
        blockHeight: rig.vm.height(),
      }),
    })),
    t.mock.method(rpc, 'getAccountInfo', (...args: unknown[]) =>
      args[0] === rig.channelId
        ? {
            send: async () => ({
              value: null,
              context: { slot: rig.vm.slot() + FAR_SLOTS },
            }),
          }
        : Reflect.apply(getAccountInfo, rpc, args),
    ),
  ];
  assert.equal(await rig.poll(1), undefined);
  for (const { mock } of ahead) mock.restore();
  assert.equal(await rig.poll(1), undefined);
  wait(rig);
  const collected = await rig.poll(1);
  assert.equal(collected?.settled.chargedAtomic, '0');
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

for (const old of [true, false])
  void test(`an unused channel ${old ? 'whose account is deleted' : 'whose account stays'} leaves no rent behind while its buyer has no token account`, async (t) => {
    const rig = await started(t, { used: false, old });
    await rig.activity.closeBuyerAccount();
    await closesWith(rig, 0n, null, await rig.seller.close());
    await paidOut(rig, old);
  });

void test('a returning buyer gets its closed token account back before the seller closes', async (t) => {
  const rig = await started(t, { used: true, old: true });
  await rig.activity.closeBuyerAccount();
  const buyer = await rig.buyerReturns();
  assert.equal(buyer.snapshot().state, SESSION_STATES.OPEN);
  await closesWith(rig, SIGNED, DEPOSIT - SIGNED, await rig.seller.close());
  assert.equal(await rig.vm.balance(rig.terms.buyer), DEPOSIT - SIGNED);
});

void test('a returning buyer sends nothing while its token account exists', async (t) => {
  const rig = await started(t, { used: true, old: true });
  const { mock } = t.mock.method(rig.chain.rpc, 'sendTransaction');
  await rig.buyerReturns();
  assert.equal(mock.callCount(), 0);
});

void test('a buyer that cannot restore its token account still returns to its channel', async (t) => {
  const rig = await started(t, { used: true, old: true });
  await rig.activity.closeBuyerAccount();
  t.mock.method(rig.chain.rpc, 'sendTransaction', () => ({
    send: () => Promise.reject(new Error('Synthetic refusal')),
  }));
  const buyer = await rig.buyerReturns();
  assert.equal(buyer.snapshot().state, SESSION_STATES.OPEN);
});
