import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import {
  batchSessionObserver,
  batchSessionSpent,
  inspectBatchPool,
  inspectBatchSession,
  proveUnsentBatchOpening,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { markedLandedRig } from './support/batch-absence';
import { topUpChannel } from './support/channel-top-up';
import { ask, rechargedRig, TOP_UP } from './support/recharged-channel';
import { sessionNativeRpc } from './support/session-native-rpc';
import {
  channelPaths,
  OFFLINE_RPC_URL,
  reconciler,
  unsentRig,
  withRpc,
  type Rig,
} from './support/unsent-opening';

const TOTAL = '1800';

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
