import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  batchSellerBuyerPaths,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { channelActivity } from '../support/channel-activity';
import {
  chargeQuestion,
  parsed,
  sharedChannelRig,
  TWIN_ID,
  TWIN_LIFETIME_MS,
  type ChannelIdentity,
} from '../support/shared-channel';

const CHARGED = '900';
const MENTIONS = 9;
const OTHER_SELLER = '56'.repeat(32);

type Rig = Awaited<ReturnType<typeof sharedChannelRig>>;

const mention = (rig: Rig, channelId: string) =>
  channelActivity(rig.vm, rig.owner.terms, channelId).mention(MENTIONS);

void test('a channel that another identity still waits for is refused before any deposit is sent', async (t) => {
  const rig = await sharedChannelRig(t);
  const registry = await rig.registry();
  const twin = await rig.twin();
  rig.dropDeposits(true);
  await assert.rejects(rig.serve(registry, twin));
  rig.dropDeposits(false);
  await assert.rejects(rig.serve(registry, rig.owner), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(await rig.spent(), 0n);
});

void test('a second identity is refused a channel that is already open', async (t) => {
  const rig = await sharedChannelRig(t);
  const registry = await rig.registry();
  const twin = await rig.twin();
  const paid = await rig.serve(registry, rig.owner);
  await assert.rejects(rig.serve(registry, twin), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(
    (await registry.list()).some((row) => row.buyerNodeId === TWIN_ID),
    false,
  );
  await chargeQuestion(paid, rig.owner, CHARGED);
  await paid.close();
  assert.equal(await rig.spent(), BigInt(CHARGED));
});

void test('two identities opening the same channel at once leave one session', async (t) => {
  const rig = await sharedChannelRig(t);
  const registry = await rig.registry();
  const identities = [await rig.twin(), rig.owner];
  const sessions = [];
  for (const { terms, payload } of identities) {
    const session = await registry
      .backend(terms.buyerNodeId)
      .create(terms, payload);
    t.after(session.dispose);
    sessions.push(session);
  }
  const opened = await Promise.allSettled(
    sessions.map((session, index) => session.open(identities[index]!.payload)),
  );
  assert.deepEqual(
    opened.flatMap((result) =>
      result.status === 'rejected' ? [String(result.reason)] : [],
    ),
    [`PaymentSessionError: ${SESSION_CODES.BINDING}`],
  );
  const held = await registry.list();
  assert.equal(held.length, 1);
  assert.equal(held[0]?.stored.snapshot.state, SESSION_STATES.OPEN);
});

void test('a second seller of the same owner does not serve a channel its own deposit did not open', async (t) => {
  const rig = await sharedChannelRig(t);
  const [first, second] = [await rig.registry(), await rig.registry('second')];
  const twin = await rig.twin({ sellerNodeId: OTHER_SELLER });
  rig.dropDeposits(true);
  const unfunded = await second
    .backend(TWIN_ID)
    .create(twin.terms, twin.payload);
  t.after(unfunded.dispose);
  await assert.rejects(unfunded.open(twin.payload));
  rig.dropDeposits(false);
  const paid = await rig.serve(first, rig.owner);
  await mention(rig, paid.snapshot().channelId);
  await assert.rejects(unfunded.open(twin.payload), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.notEqual(unfunded.snapshot().state, SESSION_STATES.OPEN);
});

void test('a second seller of the same owner never closes a channel its own deposit did not open', async (t) => {
  const rig = await sharedChannelRig(t);
  const [first, second] = [await rig.registry(), await rig.registry('second')];
  const twin = await rig.twin({ sellerNodeId: OTHER_SELLER });
  rig.dropDeposits(true);
  const unfunded = await second
    .backend(TWIN_ID)
    .create(twin.terms, twin.payload);
  t.after(unfunded.dispose);
  await assert.rejects(unfunded.open(twin.payload));
  rig.dropDeposits(false);
  const paid = await rig.serve(first, rig.owner);
  assert.equal(unfunded.snapshot().channelId, paid.snapshot().channelId);
  await chargeQuestion(paid, rig.owner, CHARGED);
  rig.advance(TWIN_LIFETIME_MS + 1);
  await unfunded.tick().catch(() => undefined);
  await unfunded.close().catch(() => undefined);
  assert.equal(await rig.spent(), 1000n);
  rig.vm.expire();
  for (let poll = 0; poll < 3; poll++) {
    await unfunded.tick().catch(() => undefined);
    rig.vm.expire();
  }
  assert.equal(unfunded.snapshot().channelId, '');
  assert.deepEqual(await second.list(), []);
  await paid.close();
  assert.equal(await rig.spent(), BigInt(CHARGED));
});

for (const state of [SESSION_STATES.OPEN, SESSION_STATES.CLOSING])
  void test(`a second seller that restarts with an unused ${state} session never closes a channel its deposit did not open`, async (t) => {
    const rig = await sharedChannelRig(t);
    const first = await rig.registry();
    let second = await rig.registry('second');
    const twin = await rig.twin({ sellerNodeId: OTHER_SELLER });
    rig.dropDeposits(true);
    const unfunded = await second
      .backend(TWIN_ID)
      .create(twin.terms, twin.payload);
    await assert.rejects(unfunded.open(twin.payload));
    rig.dropDeposits(false);
    await unfunded.dispose();
    await second.dispose();
    const { state: path } = batchSellerBuyerPaths(
      batchSellerPathsIn({ GYBLOS_HOME: join(rig.root, 'second') }),
      TWIN_ID,
    );
    await writeFile(
      path,
      JSON.stringify({ ...parsed(await readFile(path, 'utf8')), state }),
      { mode: 0o600 },
    );
    const paid = await rig.serve(first, rig.owner);
    await chargeQuestion(paid, rig.owner, CHARGED);
    second = await rig.registry('second');
    const restored = await second.backend(TWIN_ID).create(twin.terms);
    t.after(restored.dispose);
    const asked = {
      requestId: '2'.repeat(32),
      requestDigest: '2'.repeat(64),
      maxAtomic: '1',
    };
    await assert.rejects(restored.reserve(asked, TWIN_ID), {
      code:
        state === SESSION_STATES.OPEN
          ? SESSION_CODES.UNVERIFIED
          : SESSION_CODES.CLOSED,
    });
    rig.advance(TWIN_LIFETIME_MS + 1);
    await assert.rejects(restored.close(), { code: SESSION_CODES.UNVERIFIED });
    await paid.close();
    assert.equal(await rig.spent(), BigInt(CHARGED));
  });

void test('a long list of unrelated transactions does not keep the place of a deposit that never opened the channel', async (t) => {
  const rig = await sharedChannelRig(t);
  const [first, second] = [await rig.registry(), await rig.registry('second')];
  const twin = await rig.twin({ sellerNodeId: OTHER_SELLER });
  const opening = parsed(twin.payload);
  assert.ok(
    'voucher' in opening &&
      opening.voucher &&
      typeof opening.voucher === 'object' &&
      'channelId' in opening.voucher &&
      typeof opening.voucher.channelId === 'string',
  );
  const { channelId } = opening.voucher;
  const activity = channelActivity(rig.vm, rig.owner.terms, channelId);
  await activity.mention(40);
  rig.dropDeposits(true);
  const unfunded = await second
    .backend(TWIN_ID)
    .create(twin.terms, twin.payload);
  t.after(unfunded.dispose);
  await assert.rejects(unfunded.open(twin.payload));
  rig.dropDeposits(false);
  await rig.serve(first, rig.owner);
  for (let poll = 0; poll < 5; poll++) {
    rig.vm.expire();
    await unfunded.tick().catch(() => undefined);
  }
  assert.equal(unfunded.snapshot().channelId, '');
  assert.deepEqual(await second.list(), []);
});

void test('a place is kept while the list of transactions of the channel is incomplete', async (t) => {
  const rig = await sharedChannelRig(t);
  const [first, second] = [await rig.registry(), await rig.registry('second')];
  const twin = await rig.twin({ sellerNodeId: OTHER_SELLER });
  rig.dropDeposits(true);
  const unfunded = await second
    .backend(TWIN_ID)
    .create(twin.terms, twin.payload);
  t.after(unfunded.dispose);
  await assert.rejects(unfunded.open(twin.payload));
  rig.dropDeposits(false);
  await rig.serve(first, rig.owner);
  const poll = async () => {
    for (let index = 0; index < 4; index++) {
      rig.vm.expire();
      await unfunded.tick().catch(() => undefined);
    }
    return (await second.list()).length;
  };
  rig.chain.incomplete(true);
  assert.equal(await poll(), 1);
  rig.chain.incomplete(false);
  assert.equal(await poll(), 0);
});

void test('a stored close below the signed total is refused', async (t) => {
  const rig = await sharedChannelRig(t);
  let registry = await rig.registry();
  const { terms } = rig.owner;
  const paid = await rig.serve(registry, rig.owner);
  await chargeQuestion(paid, rig.owner, CHARGED);
  rig.dropDeposits(true);
  await assert.rejects(paid.close());
  await paid.dispose();
  await registry.dispose();
  const { state: path } = batchSellerBuyerPaths(rig.paths, terms.buyerNodeId);
  const stored = parsed(await readFile(path, 'utf8'));
  assert.ok('closing' in stored && 'opening' in stored);
  const { closing, opening } = stored;
  assert.ok(closing && typeof closing === 'object');
  assert.ok(opening && typeof opening === 'object' && 'voucher' in opening);
  await writeFile(
    path,
    JSON.stringify({
      ...stored,
      closing: { ...closing, voucher: opening.voucher },
    }),
    { mode: 0o600 },
  );
  registry = await rig.registry();
  await assert.rejects(registry.backend(terms.buyerNodeId).create(terms));
  assert.equal(await rig.spent(), 1000n);
});

void test('the buyer identity that opened a channel keeps it after the seller restarts', async (t) => {
  const rig = await sharedChannelRig(t);
  let registry = await rig.registry();
  const opened = await rig.serve(registry, rig.owner);
  await chargeQuestion(opened, rig.owner, '100');
  await opened.dispose();
  await registry.dispose();
  registry = await rig.registry();
  const { terms, payload } = rig.owner;
  const restored = await registry
    .backend(terms.buyerNodeId)
    .create(terms, payload);
  t.after(restored.dispose);
  await restored.open(payload);
  await chargeQuestion(restored, rig.owner, '200', '2');
  await restored.close();
  assert.equal(await rig.spent(), 300n);
});
