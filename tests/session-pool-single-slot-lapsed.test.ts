import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { closedChannelRig } from './support/closed-channel';
import { everyWrite } from './support/journal-writes';
import { refusedOpening } from './support/refused-opening';
import { singleSlot } from './support/single-slot';

const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;

async function question(
  { f }: Awaited<ReturnType<typeof closedChannelRig>>,
  id: number,
) {
  f.a.time(f.a.now() + 1);
  const { quote, input } = f.offers[0]!;
  return [await quote(id), input] as const;
}

const PREPARED = {
  'in the place of a closed one': async (t: TestContext) => {
    const rig = await closedChannelRig(t, 1);
    const open = await singleSlot(rig);
    const { terms, seller } = rig.f.a;
    await seller().close();
    const buyer = open(t);
    await buyer.reconcileNow(terms.sellerNodeId, t.signal);
    await assert.rejects(
      buyer.execute(...(await question(rig, 2)), t.signal),
      refusedOpening,
    );
    await buyer.close();
    return { rig, open, prior: '40' };
  },
  'by an earlier release': async (t: TestContext) => {
    const rig = await closedChannelRig(t, 0);
    const pool = await rig.f.options.pool();
    await pool.allocate(rig.f.a.terms);
    await pool.dispose();
    return { rig, open: await singleSlot(rig), prior: undefined };
  },
};

for (const [name, prepare] of Object.entries(PREPARED))
  void test(`a single-slot channel prepared ${name} and never opened is replaced after its time ends, also after a cut at any write`, async (t) => {
    const { rig, open, prior } = await prepare(t);
    const { a, paths } = rig.f;
    const old = await rig.row();
    assert.equal(old?.legacy, true);
    assert.equal(old.stored?.empty, true);
    a.time(old.terms.expiresAt + 1);
    assert.equal(await rig.eligible(CONTINUE), null);
    const buyer = open(t);
    const asked = await question(rig, 3);
    const moments = await everyWrite(t, paths.directory, () =>
      assert.rejects(buyer.execute(...asked, t.signal), refusedOpening),
    );
    await buyer.close();
    const turned: boolean[] = [];
    for (const [index, restore] of moments.entries()) {
      await restore();
      const next = open(t);
      assert.equal(await next.unresolved(a.terms.sellerNodeId), false);
      const row = await rig.row();
      assert.equal(row?.legacy, true);
      assert.equal(row.priorSpentAtomic, prior);
      turned.push(row.terms.expiresAt > old.terms.expiresAt);
      const again = await question(rig, 10 + index);
      await assert.rejects(next.execute(...again, t.signal), refusedOpening);
      await next.close();
    }
    const first = turned.indexOf(true);
    assert.ok(first > 0);
    assert.ok(turned.slice(first).every(Boolean));
  });
