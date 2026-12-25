import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  batchSessionSpent,
  finalizedKeyCharge,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { blockTestMeter } from './support/batch-block-product';
import { closedChannelRig } from './support/closed-channel';
import { refusedOpening } from './support/refused-opening';

const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
const LOST_PART = {
  'the first part, which the seller never got': [0, false],
  'the first part, which the seller collected': [0, true],
  'a middle part, which the seller never got': [1, false],
  'a middle part, which the seller collected': [1, true],
} as const;

async function lostPart(t: TestContext, index: number, collected: boolean) {
  const rig = await closedChannelRig(t, 1, true);
  const { a, options, offers, paths } = rig.f;
  const base = BigInt((await rig.row())!.stored!.snapshot.cumulativeAtomic);
  const seller = a.seller();
  const accept = seller.acceptBlock.bind(seller);
  const lost = t.mock.method(
    seller,
    'acceptBlock',
    async (...args: Parameters<typeof accept>) => {
      if (args[0].index < index) return accept(...args);
      if (collected && args[0].index === index) await accept(...args);
      throw new Error('synthetic connection that ended');
    },
  );
  await assert.rejects(rig.ask(2));
  await rig.buyer.close();
  lost.mock.restore();
  const channel = batchPoolChannelPaths(paths, a.terms.sellerNodeId);
  const { state } = channel;
  const record = JSON.parse(await readFile(state, 'utf8'));
  const asked = Object.values<{
    requestId: string;
    requestDigest: string;
    maxAtomic: string;
    accepted: boolean;
  }>(record.requests).find((request) => !request.accepted);
  assert.ok(asked);
  const { pending } = record.blocks[asked.requestId];
  assert.equal(pending.intent.index, index);
  assert.equal(pending.intent.terminal, false);
  assert.ok(pending.voucher);
  const buyer = createBuyerSessionPool({
    ...options,
    meter: blockTestMeter,
    operationMs: 2_000,
  });
  t.after(buyer.close);
  const cut = offers[0]!.input;
  const rewritten = async (change: (journal: typeof record) => void) => {
    const journal = JSON.parse(await readFile(state, 'utf8'));
    change(journal);
    await writeFile(state, JSON.stringify(journal), { mode: 0o600 });
    return inspectBatchSession(channel);
  };
  return {
    ...rig,
    rewritten,
    requestId: asked.requestId,
    base,
    buyer,
    signed: BigInt((await rig.row())!.stored!.snapshot.cumulativeAtomic),
    keyCharge: () => {
      const { sellerNodeId, buyer: payer, network, mint } = a.terms;
      return finalizedKeyCharge(
        channel,
        { ...asked, executionDigest: asked.requestDigest, sellerNodeId },
        { payer, network, mint },
        a.terms.buyerNodeId,
        async () => undefined,
      );
    },
    sameQuestion: async (id: number) =>
      buyer.execute(await offers[1]!.quote(id), cut, t.signal),
    otherQuestion: async (id: number) =>
      buyer.execute(
        await offers[0]!.quote(id),
        {
          ...cut,
          messages: [{ role: FREE_CHAT_ROLES.USER, content: 'another one' }],
        },
        t.signal,
      ),
    settledAt: async (chargedAtomic: bigint) =>
      rewritten((closed) => {
        closed.settlement.chargedAtomic = String(chargedAtomic);
        closed.settlement.refundedAtomic = String(
          BigInt(a.terms.depositAtomic) - chargedAtomic,
        );
      }),
  };
}

for (const [name, [index, collected]] of Object.entries(LOST_PART)) {
  void test(`a closed channel can be replaced after the buyer signed ${name}`, async (t) => {
    const f = await lostPart(t, index, collected);
    const { a, offers } = f.f;
    const settled = await a.seller().close();
    const charged = BigInt(settled.chargedAtomic);
    if (collected) assert.equal(charged, f.signed);
    else assert.ok(charged < f.signed);
    assert.equal(charged > f.base, collected || index > 0);
    assert.equal(await f.buyer.unresolved(a.terms.sellerNodeId), false);
    const stored = (await f.row())?.stored;
    assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(stored.recoverable, false);
    assert.equal(stored.archivedProof, true);
    assert.equal(batchSessionSpent(stored), String(charged));
    assert.equal(
      charged + BigInt(stored.settlementRefundAtomic ?? '0'),
      BigInt(a.terms.depositAtomic),
    );
    assert.equal(await f.keyCharge(), String(charged - f.base));
    assert.equal(await f.eligible(CONTINUE), null);
    const chargedOnce = async (id: number) => {
      await assert.rejects(f.sameQuestion(id), {
        code: SESSION_CODES.STATUS_UNKNOWN,
      });
      assert.equal(offers[1]!.generations(), 0);
    };
    if (charged > f.base) await chargedOnce(3);
    else await f.sameQuestion(3);
    a.time(a.now() + 1);
    await assert.rejects(f.otherQuestion(4), refusedOpening);
    assert.equal((await f.row())?.priorSpentAtomic, String(charged));
    if (charged > f.base) await chargedOnce(5);
  });

  void test(`the buyer waits while the chain cannot be read after it signed ${name}`, async (t) => {
    const f = await lostPart(t, index, collected);
    const { a } = f.f;
    a.confirmed(false);
    await assert.rejects(a.seller().close());
    await f.buyer.reconcile(t.signal, a.terms.sellerNodeId);
    const stored = (await f.row())?.stored;
    assert.equal(stored?.pending, true);
    assert.equal(stored.settlementChargeAtomic, undefined);
    assert.equal(batchSessionSpent(stored), String(f.signed));
    assert.equal(await f.keyCharge(), undefined);
    assert.equal(await f.eligible(CONTINUE), SESSION_CODES.STATUS_UNKNOWN);
    a.confirmed(true);
    await a.seller().close();
    assert.equal(await f.buyer.unresolved(a.terms.sellerNodeId), false);
    assert.equal(await f.eligible(CONTINUE), null);
  });
}

void test('a closed channel whose total matches no signed part stays under review', async (t) => {
  const f = await lostPart(t, 1, false);
  const settled = await f.f.a.seller().close();
  await f.buyer.unresolved(f.f.a.terms.sellerNodeId);
  const charged = BigInt(settled.chargedAtomic);
  for (const total of [f.base, charged - 1n, charged + 1n]) {
    const stored = await f.settledAt(total);
    assert.equal(stored?.recoverable, true, String(total));
    assert.equal(stored.archivedProof, undefined);
    assert.equal(batchSessionSpent(stored), String(total));
  }
});

void test('a lost part stays under review without its question or while the channel is closing', async (t) => {
  const f = await lostPart(t, 1, false);
  await f.f.a.seller().close();
  await f.buyer.unresolved(f.f.a.terms.sellerNodeId);
  assert.equal((await f.rewritten(() => {}))?.recoverable, false);
  const closing = await f.rewritten((record) => {
    record.state = SESSION_STATES.CLOSING;
  });
  assert.equal(closing?.recoverable, true);
  assert.equal(closing.pending, true);
  const unknown = await f.rewritten((record) => {
    record.state = SESSION_STATES.CLOSED;
    delete record.blocks[f.requestId].questionDigest;
  });
  assert.equal(unknown?.recoverable, true);
  assert.equal(unknown.archivedProof, undefined);
});
