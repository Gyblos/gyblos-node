import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

for (const order of orders) {
  void test(`one signed channel settles three requests in order ${order.join('-')}`, async (t) => {
    const rig = await sessionRig({ maxInFlight: 3, depositAtomic: '1000' });
    t.after(rig.dispose);
    const { buyer } = rig;
    const seller = rig.seller();
    const peer = rig.terms.buyerNodeId;
    await seller.open(await buyer.open(undefined, true));
    const channelId = buyer.snapshot().channelId;
    type Row = {
      entry: ReturnType<typeof rig.request>;
      prefix: bigint;
      final: bigint;
      charged: bigint;
    };
    const rows = [
      { entry: rig.request(1, '200'), prefix: 10n, final: 85n, charged: 0n },
      { entry: rig.request(2, '300'), prefix: 25n, final: 150n, charged: 0n },
      { entry: rig.request(3, '500'), prefix: 60n, final: 420n, charged: 0n },
    ] satisfies [Row, Row, Row];
    for (const { entry } of rows) {
      await buyer.beginBlocks(entry);
      await seller.reserveBlocks(entry, peer);
    }
    assert.equal(buyer.snapshot().reservedAtomic, '1000');
    const total = () => rows.reduce((sum, row) => sum + row.charged, 0n);
    async function accept(i: (typeof order)[number], terminal: boolean) {
      const row = rows[i];
      const amount = terminal ? row.final : row.prefix;
      const base = total() - row.charged;
      const intent = blockIntent(
        row.entry,
        Number(terminal),
        String(amount),
        terminal,
        String(base),
      );
      await seller.checkpoint(intent);
      const voucher = await buyer.approveBlock(intent, String(amount));
      row.charged = amount;
      assert.equal(voucher.channelId, channelId);
      assert.equal(voucher.maxClaimableAmount, String(total()));
      await seller.acceptBlock(intent, voucher, peer);
      await buyer.acknowledgeBlock(intent);
      assert.deepEqual(buyer.snapshot(), seller.snapshot());
      assert.equal(buyer.snapshot().cumulativeAtomic, String(total()));
      const held = rows.reduce(
        (sum, item) =>
          item.charged === item.final
            ? sum
            : sum + BigInt(item.entry.maxAtomic) - item.charged,
        0n,
      );
      assert.equal(buyer.snapshot().reservedAtomic, String(held));
    }
    for (const i of [0, 1, 2] as const) await accept(i, false);
    for (const i of order) await accept(i, true);
    assert.deepEqual(rig.calls, ['deposit']);
    const settlement = await seller.close();
    assert.equal(settlement.channelId, channelId);
    assert.equal(settlement.chargedAtomic, '655');
    assert.equal(settlement.refundedAtomic, '345');
    await buyer.reconcile(rig.sellerOptions.observe);
    for (const side of [buyer, seller]) {
      assert.equal(side.snapshot().state, SESSION_STATES.CLOSED);
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '655');
    }
  });
}
