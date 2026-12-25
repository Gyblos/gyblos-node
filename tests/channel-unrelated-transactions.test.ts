import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { AccountRole, address } from '@solana/kit';

import {
  batchSessionObserver,
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { renewalSettlementReader } from '../packages/payments-upto/src/channel-reconcile-settlement-readers';
import { batchNativeFinancial } from './support/batch-native';
import { payOutWhileOpen, topUpChannel } from './support/channel-top-up';
import {
  ask,
  emptiedRig,
  openRig,
  recoveryOptions,
  TOP_UP,
} from './support/recharged-channel';
import { sessionNativeRpc } from './support/session-native-rpc';
import { OFFLINE_RPC_URL, type Rig } from './support/unsent-opening';

const MORE_THAN_ONE_READ = 60;
const MORE_THAN_ONE_LISTING = 330;

let named = 0;

async function nameChannel(rig: Rig, channelId: string, times: number) {
  for (let sent = 0; sent < times; sent++) {
    const data = Buffer.from([2, 0, 0, 0, 0]);
    data.writeUInt32LE(200_000 + named++, 1);
    await rig.vm.send([
      {
        programAddress: address('ComputeBudget111111111111111111111111111111'),
        accounts: [{ address: address(channelId), role: AccountRole.READONLY }],
        data,
      },
    ]);
  }
}

function observerOf(rig: Rig, rpc = sessionNativeRpc(rig.vm).rpc) {
  return batchSessionObserver({
    terms: rig.terms,
    paths: rig.sellerOptions.paths,
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
  });
}

function historyReader(rig: Rig, paths: Rig['buyerOptions']['paths']) {
  const read = renewalSettlementReader({
    paths,
    rpcUrl: OFFLINE_RPC_URL,
    rpc: sessionNativeRpc(rig.vm).rpc,
  });
  return async (channelId: string) => {
    const found = await read(rig.terms, channelId);
    assert.ok(found);
    return found;
  };
}

async function observedRig(t: Parameters<typeof openRig>[0]) {
  const opened = await openRig(t);
  const { rig } = opened;
  delete rig.sellerOptions.pollMs;
  const useObserver = () => {
    const current = observerOf(rig);
    rig.sellerOptions.observe = current.settlement;
    rig.sellerOptions.chainStatus = current.chainStatus;
  };
  useObserver();
  await rig.restart();
  await ask(rig, '700');
  return { ...opened, useObserver };
}

for (const times of [MORE_THAN_ONE_READ, MORE_THAN_ONE_LISTING])
  void test(`a seller closes after ${times} unrelated transactions name its channel`, async (t) => {
    const { rig, channelId } = await observedRig(t);
    await nameChannel(rig, channelId, times);
    const settled = await rig.seller().close();
    assert.equal(settled?.chargedAtomic, '700');
    assert.equal(
      await rig.vm.balance(rig.terms.buyer),
      rig.before.buyer - 700n,
    );
  });

void test('a seller records its settlement when unrelated transactions follow it', async (t) => {
  const { rig, channelId, useObserver } = await observedRig(t);
  const { facilitator } = rig.sellerOptions;
  rig.sellerOptions.facilitator = async (...args) => {
    const scheme = await facilitator(...args);
    return new Proxy(scheme, {
      get: (target, name) =>
        name === 'settle'
          ? async (...input: Parameters<typeof target.settle>) => {
              const response = await target.settle(...input);
              await nameChannel(rig, channelId, MORE_THAN_ONE_LISTING);
              throw new Error('Synthetic reply lost', { cause: response });
            }
          : Reflect.get(target, name),
    });
  };
  await rig.restart();
  await assert.rejects(rig.seller().close());
  rig.sellerOptions.facilitator = facilitator;
  useObserver();
  await rig.restart();
  assert.equal((await rig.seller().close())?.chargedAtomic, '700');
});

async function recovers(
  options: ReturnType<typeof recoveryOptions>,
  attempts: number,
) {
  for (let failed = 1; failed < attempts; failed++)
    await assert.rejects(recoverBatchBuyer(options), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  return recoverBatchBuyer(options);
}

async function withdraws(
  rig: Rig,
  clock: { now: number },
  flood: () => Promise<void>,
) {
  const options = recoveryOptions(rig, clock);
  assert.equal((await recovers(options, 1))?.settlement, null);
  await flood();
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  await recoverBatchBuyer(options);
  await recoverBatchBuyer({
    ...options,
    waitForFinal: false,
  });
  return options;
}

for (const times of [MORE_THAN_ONE_READ, MORE_THAN_ONE_LISTING]) {
  void test(`a buyer withdraws with ${times} unrelated transactions before and after`, async (t) => {
    const { rig, clock, channelId } = await openRig(t);
    await rig.dispose();
    const flood = () => nameChannel(rig, channelId, times);
    await flood();
    const options = await withdraws(rig, clock, flood);
    assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
    await recoverBatchBuyer(options);
    const stored = await inspectBatchSession(options.paths);
    assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(stored?.settled, true);
    const { settlement } = JSON.parse(
      await readFile(options.paths.state, 'utf8'),
    );
    assert.equal(settlement.refundedAtomic, rig.terms.depositAtomic);
    const renewal = historyReader(rig, options.paths);
    assert.equal((await renewal(channelId)).chargedAtomic, '0');
  });

  void test(`a buyer withdraws the rest after a payout and ${times} unrelated transactions`, async (t) => {
    const { rig, clock, channelId } = await observedRig(t);
    await payOutWhileOpen(rig);
    await rig.dispose();
    const flood = () => nameChannel(rig, channelId, times);
    await flood();
    const options = await withdraws(rig, clock, flood);
    assert.equal(
      await rig.vm.balance(rig.terms.buyer),
      rig.before.buyer - 700n,
    );
    const stored = await inspectBatchSession(options.paths);
    assert.equal(stored?.settled, undefined);
  });

  void test(`a seller collects the rest after a payout and ${times} unrelated transactions`, async (t) => {
    const { rig, channelId } = await observedRig(t);
    await payOutWhileOpen(rig);
    await ask(rig, '100', '100', '2');
    await nameChannel(rig, channelId, times);
    await assert.rejects(rig.seller().close(), {
      code:
        times === MORE_THAN_ONE_READ
          ? SESSION_CODES.UNAVAILABLE
          : SESSION_CODES.UNVERIFIED,
    });
    assert.equal(
      await rig.vm.balance(rig.terms.buyer),
      rig.before.buyer - 800n,
    );
    assert.equal(
      await rig.vm.balance(rig.terms.payTo),
      rig.before.seller +
        BigInt(settlementShares('800', rig.terms.protocolFeeBps).sellerAtomic),
    );
  });
}

void test('a channel named before its opening lands still opens, closes and withdraws', async (t) => {
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  for (const withdraw of [false, true]) {
    const rig = await batchNativeFinancial(() => clock.now, {
      buyerNodeId: '12'.repeat(32),
      sellerNodeId: '34'.repeat(32),
    });
    t.after(() => rig.dispose());
    const payload = await rig.buyer.open();
    const { channelId } = rig.buyer.snapshot();
    await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
    await rig.seller().open(payload);
    const observer = observerOf(rig);
    assert.equal(await observer.opening(JSON.parse(payload)), true);
    if (withdraw) {
      await rig.dispose();
      await withdraws(rig, clock, async () => {});
      assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
    } else {
      delete rig.sellerOptions.pollMs;
      rig.sellerOptions.observe = observer.settlement;
      rig.sellerOptions.chainStatus = observer.chainStatus;
      await rig.restart();
      await ask(rig, '700');
      assert.equal((await rig.seller().close())?.chargedAtomic, '700');
    }
  }
});

void test('a buyer records a close that unrelated transactions precede and follow', async (t) => {
  const { rig, clock, channelId } = await observedRig(t);
  await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
  await rig.seller().close();
  await rig.dispose();
  await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
  const options = recoveryOptions(rig, clock);
  assert.equal((await recovers(options, 3))?.settlement?.chargedAtomic, '700');
  const stored = await inspectBatchSession(options.paths);
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
});

void test('a slow chain read does not stop a close', async (t) => {
  const { rig, channelId } = await observedRig(t);
  await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
  const local = sessionNativeRpc(rig.vm);
  const started = performance.now();
  let slowed = 0;
  t.mock.method(performance, 'now', () => started + slowed);
  local.beforeReceiptRead(async () => {
    slowed += 800;
  });
  const observer = observerOf(rig, local.rpc);
  assert.equal(await observer.settlement(channelId), undefined);
});

void test('a close with a wrong share is refused when the history is too long', async (t) => {
  const { rig, channelId } = await observedRig(t);
  await rig.seller().close();
  const local = sessionNativeRpc(rig.vm);
  local.incomplete(true);
  const observer = observerOf(rig, local.rpc);
  assert.equal((await observer.settlement(channelId))?.chargedAtomic, '700');
  local.wrongFee(true);
  await assert.rejects(observer.settlement(channelId), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('a buyer withdraws after its opening expired and the history is too long', async (t) => {
  const { rig, clock, channelId } = await openRig(t);
  await rig.dispose();
  await nameChannel(rig, channelId, MORE_THAN_ONE_LISTING);
  rig.vm.expire();
  await withdraws(rig, clock, async () => {});
  assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
});

void test('unrelated transactions never hide a recharge after a payout', async (t) => {
  for (const times of [MORE_THAN_ONE_READ, MORE_THAN_ONE_LISTING]) {
    const { rig, clock } = await emptiedRig(t);
    const { channelId } = rig.buyer.snapshot();
    await nameChannel(rig, channelId, times);
    await topUpChannel(rig, TOP_UP);
    const options = await withdraws(rig, clock, async () => {});
    await recoverBatchBuyer({
      ...options,
      signal: AbortSignal.timeout(1500),
    }).catch(() => undefined);
    assert.equal(
      await rig.vm.balance(rig.terms.buyer),
      rig.before.buyer - 10_000n,
    );
    const stored = await inspectBatchSession(options.paths);
    assert.equal(stored?.settled, undefined);
    t.mock.restoreAll();
  }
});
