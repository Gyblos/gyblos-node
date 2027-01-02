import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  openBatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sellerRegistryRig } from '../support/seller-session-registry';

void test('one seller pins the signed window per buyer across a capacity change and restart', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await sellerRegistryRig(3);
  t.after(rig.dispose);
  const before = rig.vm.sends();
  const widths = [undefined, 2];
  const registry = await openBatchSellerRegistry({
    ...rig.options,
    blockWindow: 4,
  });
  try {
    const excess = rig.buyers[2]!;
    await assert.rejects(
      registry
        .backend(excess.terms.buyerNodeId)
        .create(excess.terms, excess.payload, 5),
    );
    assert.equal(rig.vm.sends(), before);
    assert.deepEqual(await registry.list(), []);
    for (const [i, width] of widths.entries()) {
      const row = rig.buyers[i]!;
      const backend = registry.backend(row.terms.buyerNodeId);
      const session = await backend.create(row.terms, row.payload, width);
      try {
        await session.open(row.payload);
        assert.equal((await backend.inspect())?.blockWindow, width);
      } finally {
        await session.dispose();
      }
    }
  } finally {
    await registry.dispose();
  }
  const resumed = await openBatchSellerRegistry({
    ...rig.options,
    blockWindow: 8,
  });
  t.after(resumed.dispose);
  for (const [i, width] of widths.entries()) {
    const row = rig.buyers[i]!;
    const backend = resumed.backend(row.terms.buyerNodeId);
    const session = await backend.create(row.terms);
    try {
      assert.equal((await backend.inspect())?.blockWindow, width);
      assert.equal(session.snapshot().state, SESSION_STATES.OPEN);
    } finally {
      await session.dispose();
    }
  }
});

void test('renewing a settled native seller accepts only the new signed profile and preserves earlier channels', async (t) => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await sellerRegistryRig(1, { buyerCount: 1 });
  t.after(rig.dispose);
  const row = rig.buyers[0]!;
  const registry = await openBatchSellerRegistry({
    ...rig.options,
    blockWindow: 4,
  });
  t.after(registry.dispose);
  const backend = registry.backend(row.terms.buyerNodeId);
  const closed: string[] = [];
  let sent = rig.vm.sends();
  for (const [i, width] of [undefined, 4, 2, undefined].entries()) {
    const terms = { ...row.terms, expiresAt: row.terms.expiresAt + i * 1000 };
    const hints = rig.vm.hints();
    const buyer =
      i === 0
        ? row.buyer
        : await createBatchBuyer({
            terms,
            maxInFlight: width,
            payer: row.payer,
            now: rig.now,
            paths: batchSessionPathsIn(
              { GYBLOS_HOME: join(rig.root, 'next-' + i) },
              'buyer',
            ),
            hints: async () => ({
              blockhash: hints.recentBlockhash,
              lastValidBlockHeight: hints.lastValidBlockHeight,
              slot: hints.recentSlot,
            }),
          });
    if (i !== 0) t.after(buyer.dispose);
    const payload = i === 0 ? row.payload : await buyer.open();
    if (i !== 0) {
      const previous = closed.at(-1)!;
      assert.ok(backend.renew);
      await backend.renew(previous, terms, payload, width);
      const stored = await backend.inspect();
      assert.equal(stored?.blockWindow, width);
      assert.deepEqual(stored?.settledChannelIds, closed);
      await assert.rejects(
        backend.create(terms, payload, width ? undefined : 2),
        { code: SESSION_CODES.BINDING },
      );
    }
    const seller = await backend.create(terms, payload, width);
    try {
      const opened = await seller.open(payload);
      assert.equal(rig.vm.sends(), sent + 1);
      assert.ok(!closed.includes(opened.channelId));
      const settled = await seller.close();
      assert.equal(settled.chargedAtomic, '0');
      assert.equal(settled.refundedAtomic, terms.depositAtomic);
      closed.push(settled.channelId);
      sent = rig.vm.sends();
    } finally {
      await seller.dispose();
    }
  }
});
