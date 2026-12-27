import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  batchSessionSpent,
  createBatchBuyer,
  finalizedKeyCharge,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { closedChannelRig } from './support/closed-channel';
import { refusedOpening } from './support/refused-opening';
import { observedSettlement } from './support/settlement-observation';

const PRICE = 40n;
const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
type Rig = Awaited<ReturnType<typeof closedChannelRig>>;

const LAST_ANSWER = {
  'the seller collected it': [1, true],
  'the seller never got its signature': [1, false],
  'the seller collected it, the first of the channel': [0, true],
  'the seller never got its signature, the first of the channel': [0, false],
} as const;

async function unconfirmed(t: TestContext, before: number, collected: boolean) {
  const rig = await closedChannelRig(t, before);
  const seller = rig.f.a.seller();
  const accept = seller.accept.bind(seller);
  const lost = t.mock.method(
    seller,
    'accept',
    async (...args: Parameters<typeof accept>) => {
      if (collected) await accept(...args);
      throw new Error('synthetic connection that ended');
    },
  );
  await rig.ask(before + 1).catch(() => undefined);
  await rig.buyer.close();
  lost.mock.restore();
  const row = await rig.row();
  const signed = BigInt(before + 1) * PRICE;
  assert.equal(row?.stored?.snapshot.cumulativeAtomic, String(signed));
  assert.equal(row.stored.pending, true);
  return { rig, signed, charged: collected ? signed : signed - PRICE };
}
function restarted({ f }: Rig, t: TestContext) {
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  return buyer;
}

for (const [name, [before, collected]] of Object.entries(LAST_ANSWER)) {
  void test(`a seller that closed the channel can be asked again after an answer that was never confirmed, and ${name}`, async (t) => {
    const { rig, charged } = await unconfirmed(t, before, collected);
    const { a, offers } = rig.f;
    await a.seller().close();
    const buyer = restarted(rig, t);
    assert.equal(await buyer.unresolved(a.terms.sellerNodeId), false);
    const stored = (await rig.row())?.stored;
    assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(stored.settlementChargeAtomic, String(charged));
    assert.equal(batchSessionSpent(stored), String(charged));
    assert.equal(
      charged + BigInt(stored.settlementRefundAtomic ?? '0'),
      BigInt(a.terms.depositAtomic),
    );
    assert.equal(await rig.eligible(CONTINUE), null);
    a.time(a.now() + 1);
    await assert.rejects(
      buyer.execute(await offers[0]!.quote(3), offers[0]!.input, t.signal),
      refusedOpening,
    );
    const next = await rig.row();
    assert.equal(next?.stored?.snapshot.channelId, '');
    assert.equal(next.priorSpentAtomic ?? '0', String(charged));
  });

  void test(`the buyer waits while the chain cannot be read after an answer that was never confirmed, and ${name}`, async (t) => {
    const { rig, signed, charged } = await unconfirmed(t, before, collected);
    const { a } = rig.f;
    a.confirmed(false);
    await a
      .seller()
      .close()
      .catch(() => undefined);
    const buyer = restarted(rig, t);
    assert.equal(await buyer.unresolved(a.terms.sellerNodeId), true);
    const stored = (await rig.row())?.stored;
    assert.equal(stored?.pending, true);
    assert.equal(stored.settlementChargeAtomic, undefined);
    assert.equal(batchSessionSpent(stored), String(signed));
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.STATUS_UNKNOWN);
    a.confirmed(true);
    await a.seller().close();
    assert.equal(await buyer.unresolved(a.terms.sellerNodeId), false);
    assert.equal(await rig.eligible(CONTINUE), null);
    assert.equal(
      batchSessionSpent((await rig.row())!.stored!),
      String(charged),
    );
  });
}

async function signedLast(t: TestContext, signs = true) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  await rig.serve(2, '40');
  await rig.buyer.dispose();
  const { payer, paths } = rig.buyerOptions;
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    payer: {
      ...payer,
      signMessages: async (...args) => {
        if (!signs) throw new Error('synthetic buyer that ended');
        return payer.signMessages(...args);
      },
    },
  });
  t.after(buyer.dispose);
  const request = rig.request(3);
  await buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '40');
  await buyer.approve(bill, '40').catch(() => undefined);
  const settled = await rig.seller().close();
  assert.equal(settled.chargedAtomic, '80');
  const { terms } = rig;
  return {
    ...rig,
    buyer,
    settled,
    stored: async () => (await inspectBatchSession(paths))!,
    keyCharge: () =>
      finalizedKeyCharge(
        paths,
        {
          ...request,
          executionDigest: request.requestDigest,
          sellerNodeId: terms.sellerNodeId,
        },
        { payer: terms.buyer, mint: terms.mint, network: terms.network },
        terms.buyerNodeId,
        async (_terms, id) => rig.observeAt(paths, id),
      ),
    closeAt: (chargedAtomic: string) =>
      buyer.reconcile(() =>
        observedSettlement(paths, {
          ...settled,
          chargedAtomic,
          refundedAtomic: String(
            BigInt(terms.depositAtomic) - BigInt(chargedAtomic),
          ),
        }),
      ),
  };
}

for (const signs of [true, false])
  void test(`a closed channel owes nothing for a last answer whose payment was ${signs ? 'signed and not sent' : 'about to be signed'}`, async (t) => {
    const f = await signedLast(t, signs);
    const open = await f.stored();
    assert.equal(open.snapshot.cumulativeAtomic, signs ? '120' : '80');
    assert.equal(open.recoverable, true);
    assert.equal(await f.keyCharge(), '0');
    await f.closeAt('80');
    const stored = await f.stored();
    assert.equal(stored.recoverable, false);
    assert.equal(stored.archivedProof, true);
    assert.equal(batchSessionSpent(stored), '80');
    assert.equal(await f.keyCharge(), '0');
  });

for (const charged of ['40', '79', '100'])
  void test(`a closed channel whose total ${charged} matches no signed payment stays under review`, async (t) => {
    const f = await signedLast(t);
    await f.closeAt(charged);
    const stored = await f.stored();
    assert.equal(stored.settled, true);
    assert.equal(stored.recoverable, true);
    assert.equal(stored.archivedProof, undefined);
    assert.equal(batchSessionSpent(stored), charged);
  });

void test('a last answer that its seller collected counts in full', async (t) => {
  const f = await signedLast(t);
  await f.closeAt('120');
  const stored = await f.stored();
  assert.equal(stored.recoverable, false);
  assert.equal(stored.archivedProof, true);
  assert.equal(batchSessionSpent(stored), '120');
  assert.equal(await f.keyCharge(), '40');
});

void test('a channel that is closing again waits for its new settlement', async (t) => {
  const f = await signedLast(t);
  await f.closeAt('80');
  assert.equal((await f.stored()).recoverable, false);
  const { state } = f.buyerOptions.paths;
  const record: unknown = JSON.parse(await readFile(state, 'utf8'));
  assert.ok(record && typeof record === 'object');
  await writeFile(
    state,
    JSON.stringify({ ...record, state: SESSION_STATES.CLOSING }),
    { mode: 0o600 },
  );
  const stored = await f.stored();
  assert.equal(stored.pending, true);
  assert.equal(stored.recoverable, true);
});
