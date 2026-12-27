import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { poolChannelSeller } from '@gyblos/buyer/channel-eligibility';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import {
  batchSessionSpent,
  finalizedKeyCharge,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { closedChannelRig } from './support/closed-channel';
import { everyWrite } from './support/journal-writes';
import { refusedOpening } from './support/refused-opening';
import { singleSlot } from './support/single-slot';

const { ASK, CONTINUE, STOP } = CHANNEL_WHEN_EXHAUSTED;
const CHARGED = '80';

async function slot(t: TestContext) {
  const rig = await closedChannelRig(t, 2);
  const { f } = rig;
  const open = await singleSlot(rig);
  const { terms, seller } = f.a;
  const { state } = f.paths.legacy;
  const journal = async () => JSON.parse(await readFile(state, 'utf8'));
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.legacy, true);
  const { requests } = await journal();
  const asked = Object.values<{
    requestId: string;
    requestDigest: string;
    maxAtomic: string;
  }>(requests).at(-1)!;
  return {
    ...rig,
    open,
    journal,
    requests,
    settled: async (listed: boolean) => {
      await seller().close();
      const buyer = open(t);
      if (listed) await buyer.reconcileNow(terms.sellerNodeId, t.signal);
      else await buyer.reconcile(t.signal);
      await buyer.close();
      assert.equal((await rig.row())?.legacy, listed || undefined);
    },
    ask: async (buyer: ReturnType<typeof open>, id = 9) => {
      f.a.time(f.a.now() + 1);
      const { quote, input } = f.offers[0]!;
      return buyer.execute(await quote(id), input, t.signal);
    },
    keyCharge: () =>
      finalizedKeyCharge(
        f.paths.legacy,
        {
          ...asked,
          executionDigest: asked.requestDigest,
          sellerNodeId: terms.sellerNodeId,
        },
        { payer: terms.buyer, network: terms.network, mint: terms.mint },
        terms.buyerNodeId,
        async () => undefined,
      ),
    spent: async () => {
      const [current] = await inspectBatchPool(f.paths);
      if (current) {
        assert.ok(current.stored);
        return String(
          BigInt(batchSessionSpent(current.stored)) +
            BigInt(current.priorSpentAtomic ?? '0'),
        );
      }
      return (await f.options.retiredTotals())?.chargedAtomic;
    },
    noSecondFile: () =>
      assert.rejects(
        access(batchPoolChannelPaths(f.paths, terms.sellerNodeId).state),
      ),
  };
}

async function reopened(rig: Awaited<ReturnType<typeof slot>>) {
  const row = await rig.row();
  assert.equal(row?.legacy, true);
  assert.equal(row.stored?.snapshot.channelId, '');
  assert.equal(row.stored.snapshot.state, SESSION_STATES.OPENING);
  assert.equal(row.priorSpentAtomic, CHARGED);
  assert.equal(await rig.spent(), CHARGED);
  const { history } = await rig.journal();
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].requests, rig.requests);
  await rig.noSecondFile();
}

for (const listed of [true, false]) {
  const name = listed ? '' : ' that left the list';
  void test(`a settled single-slot channel${name} is replaced in the same file, with the old one as history`, async (t) => {
    const rig = await slot(t);
    await rig.settled(listed);
    assert.equal(await rig.spent(), CHARGED);
    assert.equal(await rig.keyCharge(), '40');
    assert.equal(await rig.eligible(CONTINUE), null);
    await assert.rejects(rig.ask(rig.open(t)), refusedOpening);
    await reopened(rig);
  });

  void test(`a settled single-slot channel${name} is not replaced under ask without the owner, nor under stop`, async (t) => {
    const rig = await slot(t);
    await rig.settled(listed);
    const before = await rig.journal();
    assert.equal(await rig.eligible(ASK), SESSION_CODES.REPLACEMENT_REQUIRED);
    assert.equal(await rig.eligible(STOP), SESSION_CODES.CLOSED);
    const { a } = rig.f;
    const { sellerNodeId } = a.terms;
    assert.equal(
      await poolChannelSeller(
        { GYBLOS_HOME: join(a.root, 'multi') },
        sellerNodeId,
      ),
      sellerNodeId,
    );
    const refuses = async (
      whenExhausted: ChannelWhenExhausted,
      code: string,
    ) => {
      const buyer = rig.open(t, whenExhausted);
      await assert.rejects(rig.ask(buyer), { code });
      await buyer.close();
      assert.deepEqual(await rig.journal(), before);
      assert.deepEqual(rig.f.a.calls, ['deposit', 'refund']);
    };
    await refuses(ASK, SESSION_CODES.REPLACEMENT_REQUIRED);
    await refuses(STOP, SESSION_CODES.CLOSED);
    await assert.rejects(
      rig.ask(rig.open(t, ASK, async () => true)),
      refusedOpening,
    );
    await reopened(rig);
  });

  void test(`a replacement of a settled single-slot channel${name} can be cut at any write`, async (t) => {
    const rig = await slot(t);
    await rig.settled(listed);
    const old = await rig.journal();
    const buyer = rig.open(t);
    const moments = await everyWrite(t, rig.f.paths.directory, () =>
      assert.rejects(rig.ask(buyer), refusedOpening),
    );
    await buyer.close();
    const read: boolean[] = [];
    for (const [index, restore] of moments.entries()) {
      await restore();
      const next = rig.open(t);
      const { sellerNodeId } = rig.f.a.terms;
      assert.equal(await next.unresolved(sellerNodeId), false);
      const journal = await rig.journal();
      const turned = journal.history !== undefined;
      if (turned) await reopened(rig);
      else assert.deepEqual(journal, old);
      assert.equal(await rig.spent(), CHARGED);
      assert.equal(await rig.eligible(CONTINUE), null);
      await assert.rejects(rig.ask(next, 20 + index), refusedOpening);
      await reopened(rig);
      await next.close();
      read.push(turned);
    }
    const first = read.indexOf(true);
    assert.ok(first > 0);
    assert.ok(read.slice(first).every(Boolean));
  });
}
