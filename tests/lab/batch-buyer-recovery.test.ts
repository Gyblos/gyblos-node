// Real batch journal and SDK/program recovery without a seller process; all keys and RPC are synthetic.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/payments-upto';
import {
  inspectBatchSession,
  openBatchBuyerPool,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { multisellerLoopback } from '../support/multiseller-session';
import { poolUnresolved } from '../support/pool-unresolved';
import { sessionNativeRpc } from '../support/session-native-rpc';

void test('a buyer independently closes and refunds its persisted batch channel while the seller is offline', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  await rig.seller().open(await rig.buyer.open());
  const channelId = rig.buyer.snapshot().channelId;
  await rig.dispose();
  const local = sessionNativeRpc(rig.vm);
  const options = {
    paths: batchSessionPathsIn({ GYBLOS_HOME: rig.root }, 'buyer'),
    payer: rig.vm.payer,
    rpcUrl: 'http://127.0.0.1:9',
    rpc: local.rpc,
    now: () => now,
  };
  const closing = await recoverBatchBuyer(options);
  assert.ok(closing);
  assert.equal(closing.channelId, channelId);
  assert.equal(closing.step, WITHDRAW_STEPS.CLOSE_REQUESTED);
  assert.equal(closing.settlement, null);
  now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(now / 1000));
  let settled = await recoverBatchBuyer(options);
  if (!settled?.settlement) settled = await recoverBatchBuyer(options);
  assert.ok(settled?.settlement);
  assert.equal(settled.settlement.chargedAtomic, '0');
  assert.equal(settled.settlement.refundedAtomic, rig.terms.depositAtomic);
  assert.equal(await rig.vm.balance(rig.terms.buyer), rig.before.buyer);
  assert.equal(
    (await inspectBatchSession(options.paths))?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
  const sends = rig.vm.sends();
  await recoverBatchBuyer(options);
  assert.equal(
    rig.vm.sends(),
    sends,
    'recovery never sends a second refund or deposit',
  );
});

void test('uncertain close preserves the request through seller grace and credits only a finalized refund', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  await rig.seller().open(await rig.buyer.open());
  const request = {
    requestId: '1'.padStart(32, '0'),
    requestDigest: '1'.padStart(64, '0'),
    maxAtomic: '200',
  };
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '100');
  await rig.buyer.approve(bill, '100');
  await rig.dispose();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  let connections = 0;
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: rig.terms.depositAtomic,
    now: () => now,
    backend: async () => {
      connections++;
      return assert.fail('Do not reconnect or replay');
    },
  });
  const local = sessionNativeRpc(rig.vm);
  const manager = createBuyerSessionPool({
    ...f.options,
    now: () => now,
    inspect: pool.list,
    pool: async () => pool,
    withdrawExpired: async (_entry, signal) =>
      recoverBatchBuyer({
        paths: paths.legacy,
        payer: rig.vm.payer,
        rpcUrl: 'http://127.0.0.1:9',
        rpc: local.rpc,
        now: () => now,
        signal,
        sleep: async () => {},
      }),
  });
  t.after(manager.close);
  const advance = (value: number) => {
    now = value;
    rig.vm.time(Math.floor(now / 1000));
  };
  const due =
    rig.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs;
  const sends = rig.vm.sends();
  advance(due - 1);
  await manager.returnExpired(t.signal);
  assert.equal(rig.vm.sends(), sends);
  const row = async () => (await pool.list())[0]!;
  assert.equal((await row()).requestId, request.requestId);
  advance(due);
  await manager.returnExpired(t.signal);
  assert.equal((await row()).stored?.snapshot.state, SESSION_STATES.CLOSING);
  assert.equal(await poolUnresolved(manager), true);
  assert.throws(manager.checkBeforeExternalExecution, {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(connections, 0);
  const requested = rig.vm.sends();
  assert.ok(requested > sends);
  advance(due + 60000);
  await manager.returnExpired(t.signal);
  assert.equal(rig.vm.sends(), requested);
  assert.equal((await row()).uncertain, true);
  assert.equal((await row()).requestId, request.requestId);
  assert.equal((await pool.budget()).availableAtomic, '0');
  advance(due + (rig.terms.withdrawDelaySeconds + 10) * 1000);
  await manager.returnExpired(t.signal);
  await manager.returnExpired(t.signal);
  const closed = await row();
  assert.equal(await poolUnresolved(manager), false);
  assert.equal(closed.stored?.settled, true);
  assert.equal(closed.requestId, null);
  assert.equal(closed.uncertain, false);
  assert.equal(closed.refundedAtomic, rig.terms.depositAtomic);
  assert.equal((await pool.budget()).availableAtomic, rig.terms.depositAtomic);
  const final = rig.vm.sends();
  await manager.returnExpired(t.signal);
  assert.equal(rig.vm.sends(), final);
});
