import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  batchSessionSpent,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { closedChannelRig } from './support/closed-channel';
import { refusedOpening } from './support/refused-opening';
import { singleSlot } from './support/single-slot';

const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
type Rig = Awaited<ReturnType<typeof closedChannelRig>>;

const stopped = async () => {
  throw new Error('synthetic connection that ended');
};
async function generations({ f }: Rig) {
  const text = await readFile(f.paths.legacy.state, 'utf8');
  return JSON.parse(text).history?.length ?? 0;
}
async function question({ f }: Rig, id: number) {
  f.a.time(f.a.now() + 1);
  const { quote, input } = f.offers[0]!;
  return [await quote(id), input] as const;
}

for (const collected of [true, false])
  void test(`a single-slot channel with an unconfirmed last answer, ${collected ? '' : 'not '}collected, is replaced only after the chain settles it`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const { a } = rig.f;
    const seller = a.seller();
    const accept = seller.accept.bind(seller);
    const lost = t.mock.method(
      seller,
      'accept',
      async (...args: Parameters<typeof accept>) => {
        if (collected) await accept(...args);
        return stopped();
      },
    );
    await rig.ask(2).catch(() => undefined);
    lost.mock.restore();
    const buyer = (await singleSlot(rig))(t);
    a.confirmed(false);
    await seller.close().catch(() => undefined);
    const { sellerNodeId, depositAtomic } = a.terms;
    assert.equal(await buyer.unresolved(sellerNodeId), true);
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.STATUS_UNKNOWN);
    await assert.rejects(buyer.execute(...(await question(rig, 3)), t.signal));
    assert.equal(await generations(rig), 0);
    assert.deepEqual(a.calls, ['deposit', 'refund']);
    a.confirmed(true);
    await seller.close();
    assert.equal(await buyer.unresolved(sellerNodeId), false);
    const charged = collected ? 80n : 40n;
    const closed = (await rig.row())?.stored;
    assert.equal(closed?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(batchSessionSpent(closed), String(charged));
    assert.equal(
      charged + BigInt(closed.settlementRefundAtomic ?? '0'),
      BigInt(depositAtomic),
    );
    assert.equal(await rig.eligible(CONTINUE), null);
    await assert.rejects(
      buyer.execute(...(await question(rig, 4)), t.signal),
      refusedOpening,
    );
    assert.equal(await generations(rig), 1);
    assert.equal((await rig.row())?.priorSpentAtomic, String(charged));
  });

void test('a single-slot channel whose money is not back is not replaced', async (t) => {
  const rig = await closedChannelRig(t, 1);
  const { a } = rig.f;
  const buyer = (await singleSlot(rig))(t);
  a.time(a.terms.expiresAt + 1);
  a.confirmed(false);
  await buyer.returnExpired(t.signal).catch(() => undefined);
  const [waiting] = await inspectBatchPool(rig.f.paths);
  assert.notEqual(waiting?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.notEqual(await rig.eligible(CONTINUE), null);
  await assert.rejects(buyer.execute(...(await question(rig, 3)), t.signal));
  assert.equal(await generations(rig), 0);
  a.confirmed(true);
  await a.seller().close();
  await buyer.reconcileNow(a.terms.sellerNodeId, t.signal);
  assert.equal(await rig.eligible(CONTINUE), null);
  await assert.rejects(
    buyer.execute(...(await question(rig, 4)), t.signal),
    refusedOpening,
  );
  assert.equal(await generations(rig), 1);
});

for (const all of [true, false])
  void test(`an API key waits for the owner who closed ${all ? 'every channel' : 'the single-slot channel'}`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const buyer = (await singleSlot(rig))(t);
    await (all
      ? buyer.settle(t.signal)
      : buyer.closeChannel(rig.f.a.terms.sellerNodeId, t.signal));
    assert.equal((await rig.row()) === undefined, all);
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
    await assert.rejects(
      buyer.execute(...(await question(rig, 3)), t.signal),
      refusedOpening,
    );
    assert.equal((await rig.row())?.stored?.closedByOwner, undefined);
    assert.equal(await rig.eligible(CONTINUE), null);
  });

void test('a question that a single-slot channel charged in part is not sold again after a replacement', async (t) => {
  const rig = await closedChannelRig(t, 1, true);
  const { a, offers } = rig.f;
  const seller = a.seller();
  const accept = seller.acceptBlock.bind(seller);
  const lost = t.mock.method(
    seller,
    'acceptBlock',
    (...args: Parameters<typeof accept>) =>
      args[0].index < 1 ? accept(...args) : stopped(),
  );
  await assert.rejects(rig.ask(2));
  lost.mock.restore();
  const buyer = (await singleSlot(rig, true))(t);
  await seller.close();
  assert.equal(await buyer.unresolved(a.terms.sellerNodeId), false);
  await buyer.reconcile(t.signal);
  const again = async (id: number) => {
    const { quote, input } = offers[1]!;
    await assert.rejects(
      buyer.execute(
        await quote(id),
        { ...input, messages: offers[0]!.input.messages },
        t.signal,
      ),
      { code: SESSION_CODES.STATUS_UNKNOWN },
    );
    assert.equal(offers[1]!.generations(), 0);
  };
  await again(3);
  const [quote, input] = await question(rig, 4);
  const messages = [{ role: FREE_CHAT_ROLES.USER, content: 'another one' }];
  await assert.rejects(
    buyer.execute(quote, { ...input, messages }, t.signal),
    refusedOpening,
  );
  assert.equal(await generations(rig), 1);
  await again(5);
});
