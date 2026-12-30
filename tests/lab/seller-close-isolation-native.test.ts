import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';

import { batchSellerBuyerPaths } from '@gyblos/config/home-payments';
import { openBatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { channelActivity } from '../support/channel-activity';
import { sellerRegistryRig } from '../support/seller-session-registry';
import { sessionNativeRpc } from '../support/session-native-rpc';
import { chargeQuestion } from '../support/shared-channel';

const NOW = 1_800_000_000_000;

async function racedDeposit(
  t: TestContext,
  before: (activity: ReturnType<typeof channelActivity>) => Promise<void>,
) {
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const rig = await sellerRegistryRig(1, { openingConfirmMs: 0 });
  t.after(rig.dispose);
  const { vm } = rig;
  const [first, second] = rig.buyers;
  assert.ok(first && second);
  const { channelId } = first.buyer.snapshot();
  const activity = channelActivity(vm, first.terms, channelId);
  await before(activity);
  let own = '';
  const chain = sessionNativeRpc(vm);
  const registry = await openBatchSellerRegistry({
    ...rig.options,
    rpc: chain.rpc,
    now: () => now,
    signer: {
      ...vm.signer,
      confirmTransaction: async (...args) => {
        await vm.signer.confirmTransaction(...args);
        if (own) return;
        own = args[0];
        await activity.topUp(1n);
      },
    },
  });
  t.after(() => registry.dispose());
  const session = await registry
    .backend(first.terms.buyerNodeId)
    .create(first.terms, first.payload);
  t.after(session.dispose);
  await assert.rejects(session.open(first.payload));
  assert.equal(session.snapshot().state, SESSION_STATES.OPENING);
  return {
    vm,
    chain,
    registry,
    session,
    second,
    channelId,
    own: () => own,
    expire() {
      now = first.terms.expiresAt + 1;
      vm.time(Math.floor(now / 1000));
    },
  };
}

void test('transactions that name a channel before its deposit do not stop the seller from closing it', async (t) => {
  const rig = await racedDeposit(t, (activity) => activity.mention(9));
  rig.expire();
  const settled = await rig.session.tick();
  assert.equal(settled?.chargedAtomic, '0');
  assert.equal(rig.session.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal(await rig.registry.permits(rig.second.terms.buyerNodeId), true);
});

void test('a transaction before the deposit that the network cannot read does not hide the deposit', async (t) => {
  let mentioned: string | undefined;
  const rig = await racedDeposit(t, async (activity) => {
    await activity.mention(1);
    mentioned = activity.latest();
  });
  assert.ok(mentioned);
  rig.chain.failTransaction(mentioned);
  rig.expire();
  for (let poll = 0; poll < 3; poll++)
    await rig.session.tick().catch(() => undefined);
  assert.equal(rig.session.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal(await rig.registry.permits(rig.second.terms.buyerNodeId), true);
});

void test('an opening whose own deposit is missing from the list is not released', async (t) => {
  const rig = await racedDeposit(t, async () => {});
  rig.chain.omitFromList(rig.own());
  for (let poll = 0; poll < 4; poll++) {
    rig.vm.expire();
    await rig.session.tick().catch(() => undefined);
  }
  assert.equal(rig.session.snapshot().channelId, rig.channelId);
});

void test('an opening whose own deposit is listed without a body is not released', async (t) => {
  const rig = await racedDeposit(t, async (activity) => {
    await activity.tokensToEscrow();
  });
  rig.chain.missingTransaction(rig.own(), true);
  for (let poll = 0; poll < 4; poll++) {
    rig.vm.expire();
    await rig.session.tick().catch(() => undefined);
  }
  assert.equal(rig.session.snapshot().channelId, rig.channelId);
});

for (const how of ['a damaged record of another buyer', 'a failed index write'])
  void test(`a seller collects a signed total after ${how}`, async (t) => {
    t.mock.method(Date, 'now', () => NOW);
    const rig = await sellerRegistryRig(3, { openingConfirmMs: 0 });
    t.after(rig.dispose);
    const registry = await rig.open();
    t.after(() => registry.dispose().catch(() => undefined));
    const [payer, other, late] = rig.buyers;
    assert.ok(payer && other && late);
    const before = await rig.vm.balance(payer.payer.address);
    const serve = async (row: typeof payer) => {
      const session = await registry
        .backend(row.terms.buyerNodeId)
        .create(row.terms, row.payload);
      t.after(() => session.dispose().catch(() => undefined));
      await session.open(row.payload);
      return session;
    };
    const paid = await serve(payer);
    await chargeQuestion(paid, payer, '900');
    await serve(other);
    if (how === 'a failed index write') {
      const root = dirname(rig.paths.state);
      await chmod(root, 0o500);
      await assert.rejects(
        registry
          .backend(late.terms.buyerNodeId)
          .create(late.terms, late.payload),
      );
      await chmod(root, 0o700);
    } else
      await writeFile(
        batchSellerBuyerPaths(rig.paths, other.terms.buyerNodeId).state,
        '{',
        { mode: 0o600 },
      );
    assert.equal((await paid.close()).chargedAtomic, '900');
    assert.equal(before - (await rig.vm.balance(payer.payer.address)), 900n);
  });

void test('a seller that opens its sessions again with a damaged one still collects from another', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const rig = await sellerRegistryRig(3, { openingConfirmMs: 0 });
  t.after(rig.dispose);
  let registry = await rig.open();
  const [payer, other] = rig.buyers;
  assert.ok(payer && other);
  const before = await rig.vm.balance(payer.payer.address);
  for (const row of [payer, other]) {
    const session = await registry
      .backend(row.terms.buyerNodeId)
      .create(row.terms, row.payload);
    await session.open(row.payload);
    if (row === payer) await chargeQuestion(session, payer, '900');
    await session.dispose();
  }
  await registry.dispose();
  await writeFile(
    batchSellerBuyerPaths(rig.paths, other.terms.buyerNodeId).state,
    '{',
    { mode: 0o600 },
  );
  registry = await rig.open();
  t.after(() => registry.dispose().catch(() => undefined));
  const paid = await registry
    .backend(payer.terms.buyerNodeId)
    .create(payer.terms);
  t.after(paid.dispose);
  assert.equal((await paid.close()).chargedAtomic, '900');
  assert.equal(before - (await rig.vm.balance(payer.payer.address)), 900n);
});
