import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import {
  batchSessionObserver,
  batchSessionSpent,
  inspectBatchPool,
  inspectBatchSession,
  proveUnsentBatchOpening,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { markedLandedRig } from './support/batch-absence';
import { batchNativeFinancial } from './support/batch-native';
import { payOutWhileOpen, topUpChannel } from './support/channel-top-up';
import { sessionNativeRpc } from './support/session-native-rpc';
import {
  channelPaths,
  OFFLINE_RPC_URL,
  reconciler,
  unsentRig,
  withRpc,
  type Rig,
} from './support/unsent-opening';

const TOP_UP = '800';
const TOTAL = '1800';

async function openRig(t: TestContext, depositAtomic?: string) {
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(
    () => clock.now,
    { buyerNodeId: '12'.repeat(32), sellerNodeId: '34'.repeat(32) },
    { depositAtomic },
  );
  t.after(() => rig.dispose());
  await rig.seller().open(await rig.buyer.open());
  return { rig, clock, channelId: rig.buyer.snapshot().channelId };
}

async function rechargedRig(t: TestContext) {
  const opened = await openRig(t);
  await topUpChannel(opened.rig, TOP_UP);
  return opened;
}

async function ask(rig: Rig, chargedAtomic: string, maxAtomic = '900') {
  const request = {
    requestId: '1'.padStart(32, '0'),
    requestDigest: '1'.padStart(64, '0'),
    maxAtomic,
  };
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, chargedAtomic);
  const voucher = await rig.buyer.approve(bill, chargedAtomic);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
}

function recoveryOptions(rig: Rig, clock: { now: number }) {
  return {
    paths: batchSessionPathsIn({ GYBLOS_HOME: rig.root }, 'buyer'),
    payer: rig.vm.payer,
    rpcUrl: OFFLINE_RPC_URL,
    rpc: sessionNativeRpc(rig.vm).rpc,
    now: () => clock.now,
  };
}

function observer(rig: Rig) {
  return batchSessionObserver({
    terms: rig.terms,
    paths: rig.sellerOptions.paths,
    rpcUrl: OFFLINE_RPC_URL,
    rpc: sessionNativeRpc(rig.vm).rpc,
  });
}

void test('a recharged open channel is still verified as open', async (t) => {
  const { rig, channelId } = await rechargedRig(t);
  const read = await observer(rig).status(
    channelId,
    new AbortController().signal,
  );
  assert.ok(read);
});

void test('an open channel that holds less than its initial deposit is refused', async (t) => {
  const { rig, channelId } = await rechargedRig(t);
  const { rpc } = sessionNativeRpc(rig.vm);
  const account = await rig.vm.accountInfo(channelId, rig.vm.network);
  assert.ok(Array.isArray(account?.data));
  const bytes = Buffer.from(String(account.data[0]), 'base64');
  const total = Buffer.alloc(8);
  total.writeBigUInt64LE(BigInt(TOTAL));
  const at = bytes.indexOf(total);
  assert.ok(at > 0);
  bytes.writeBigUInt64LE(BigInt(rig.terms.depositAtomic) - 1n, at);
  const short = withRpc(rpc, {
    getAccountInfo: (...args: Parameters<typeof rpc.getAccountInfo>) => ({
      send: async () => {
        const found = await rpc.getAccountInfo(...args).send();
        assert.ok(found.value);
        return {
          ...found,
          value: { ...found.value, data: [bytes.toString('base64'), 'base64'] },
        };
      },
    }),
  });
  await assert.rejects(
    batchSessionObserver({
      terms: rig.terms,
      paths: rig.sellerOptions.paths,
      rpcUrl: OFFLINE_RPC_URL,
      rpc: short,
    }).status(channelId, new AbortController().signal),
    { code: SESSION_CODES.UNVERIFIED },
  );
});

void test('a journal whose charge and refund do not cover the initial deposit is refused', async (t) => {
  const { rig } = await rechargedRig(t);
  await ask(rig, '700');
  await rig.seller().close();
  const { paths } = rig.sellerOptions;
  const journal = JSON.parse(await readFile(paths.state, 'utf8'));
  journal.settlement.refundedAtomic = '299';
  await writeFile(paths.state, JSON.stringify(journal));
  await assert.rejects(inspectBatchSession(paths));
  journal.settlement.refundedAtomic = '300';
  await writeFile(paths.state, JSON.stringify(journal));
  assert.equal(
    (await inspectBatchSession(paths))?.settlementRefundAtomic,
    '300',
  );
});

void test('a seller closes a recharged channel and both journals keep the whole refund', async (t) => {
  const { rig, channelId } = await rechargedRig(t);
  await ask(rig, '700');
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, '700');
  assert.equal(closed.refundedAtomic, '1100');
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 700n,
    'the buyer pays only the charge',
  );
  const found = await rig.buyer.reconcile((id) => observer(rig).settlement(id));
  assert.equal(found?.refundedAtomic, '1100');
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.ok(stored);
  assert.equal(stored.snapshot.channelId, channelId);
  assert.equal(stored.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored.settlementRefundAtomic, '1100');
  assert.equal(batchSessionSpent(stored), '700');
  const [row] = buyerChannelRows(
    [
      {
        terms: rig.terms,
        legacy: true,
        ready: true,
        requestId: null,
        uncertain: false,
        refundedAtomic: '0',
        stored,
      },
    ],
    Date.now(),
  );
  assert.equal(row?.usedAtomic, '700');
  assert.equal(row?.returnsAtomic, '1100');
});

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
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  await assert.rejects(
    recoverBatchBuyer({ ...options, signal: AbortSignal.timeout(3000) }),
  );
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - 700n,
    'the withdrawal still returns the unspent money',
  );
  const stored = await inspectBatchSession(options.paths);
  assert.notEqual(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored?.settled, undefined);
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
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  await assert.rejects(
    recoverBatchBuyer({ ...options, signal: AbortSignal.timeout(3000) }),
  );
  assert.equal((await inspectBatchSession(options.paths))?.settled, undefined);
});

void test('a buyer withdraws a recharge made after the seller took the whole first deposit', async (t) => {
  const { rig, clock } = await openRig(t, '10000');
  delete rig.sellerOptions.pollMs;
  await rig.restart();
  await ask(rig, '10000', '10000');
  await rig.dispose();
  await payOutWhileOpen(rig);
  await topUpChannel(rig, TOP_UP);
  const spent = rig.before.buyer - 10_000n;
  assert.equal(await rig.vm.balance(rig.terms.buyer), spent - BigInt(TOP_UP));
  const options = recoveryOptions(rig, clock);
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  await recoverBatchBuyer({
    ...options,
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
  assert.equal(await rig.vm.balance(rig.terms.buyer), spent);
  assert.equal((await inspectBatchSession(options.paths))?.settled, undefined);
});

void test('a recharged opening that the seller returned whole is proven returned', async (t) => {
  const { financial, options } = await markedLandedRig(t);
  await topUpChannel(financial, TOP_UP);
  await financial.seller().close();
  const proven = await proveUnsentBatchOpening(
    {
      pool: options.paths,
      row: {
        terms: financial.terms,
        legacy: true,
        ready: true,
        requestId: null,
        uncertain: false,
        refundedAtomic: '0',
        stored: undefined,
      },
      now: Date.now,
      rpcUrl: OFFLINE_RPC_URL,
      rpc: options.rpc,
      flights: new Map(),
      release: async () => true,
    },
    new AbortController().signal,
  );
  assert.equal(proven, true);
  const stored = await inspectBatchSession(options.paths.legacy);
  assert.equal(stored?.openingReturned, true);
  assert.equal(stored.settlementRefundAtomic, TOTAL);
});

void test('the pool credits a returned recharge and lets the buyer open again', async (t) => {
  const rig = await unsentRig(t, false);
  const { terms, root } = rig.rig;
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  await rig.rig.seller().open(JSON.stringify(journal.opening));
  await topUpChannel(rig.rig, TOP_UP);
  await rig.rig.seller().close();
  const reconcile = reconciler(rig.local.rpc, rig.release, rig.records);
  assert.equal(
    await reconcile(rig.pool, rig.entries, {}, new AbortController().signal),
    true,
  );
  const [row] = await inspectBatchPool(batchPoolPathsIn({ GYBLOS_HOME: root }));
  assert.equal(row?.refundedAtomic, TOTAL);
  const [recovered] = await buyerRecoveryChannels({ GYBLOS_HOME: root });
  assert.equal(recovered?.spentAtomic, '0');
  assert.equal(recovered.refundedAtomic, TOTAL);
  assert.equal(row.uncertain, false);
  const decision = await paidChannelEligibility(
    { GYBLOS_HOME: root },
    {
      payer: terms.buyer,
      network: terms.network,
      mint: terms.mint,
      nodeId: terms.sellerNodeId,
      owner: terms.owner,
      replacementAuthorized: true,
      renewalPolicy: {
        depositAtomic: terms.depositAtomic,
        automaticChannels: true,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: terms.depositAtomic,
      },
    },
    Date.now,
    async () => assert.fail('the refunded channel needs no new observation'),
    new AbortController().signal,
  );
  assert.equal(decision.blocker, null);
});
