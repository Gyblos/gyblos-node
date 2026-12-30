import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockIntent } from '../support/session-block-intent';
import { validatorDistribution } from './channel-settlement';
import { validatorChannel } from './channel-validator';

for (const incremental of [false, true]) {
  void test(
    'F02 ' +
      (incremental ? 'incremental' : 'final-only') +
      ' local distribution across three interleaved requests',
    { timeout: 165000 },
    async (t) => {
      const f = await validatorChannel(
        t,
        '12'.repeat(32),
        '34'.repeat(32),
        true,
        3,
      );
      const { terms, buyer } = f;
      const seller = f.seller();
      const peer = terms.buyerNodeId;
      const channelId = buyer.snapshot().channelId;
      const { balances, distribute } = await validatorDistribution(
        t,
        f,
        incremental,
      );
      const request = (n: number, maxAtomic: string) => ({
        requestId: n.toString(16).padStart(32, '0'),
        requestDigest: n.toString(16).padStart(64, '0'),
        maxAtomic,
      });
      const a = request(1, '300000');
      const b = request(2, '200000');
      const c = request(3, '100000');
      const check = (signed: string, available: bigint) => {
        for (const side of [buyer, seller]) {
          const snapshot = side.snapshot();
          assert.equal(snapshot.channelId, channelId);
          assert.equal(snapshot.cumulativeAtomic, signed);
          assert.equal(
            1000000n - BigInt(signed) - BigInt(snapshot.reservedAtomic),
            available,
          );
        }
      };
      const accept = async (intent: ReturnType<typeof blockIntent>) => {
        await seller.checkpoint(intent);
        const voucher = await buyer.approveBlock(
          intent,
          intent.bill.chargedAtomic,
        );
        await seller.acceptBlock(intent, voucher, peer);
        await buyer.acknowledgeBlock(intent);
        assert.equal(voucher.maxClaimableAmount, intent.bill.cumulativeAtomic);
        await distribute(voucher);
        if (incremental) {
          const before = seller.snapshot();
          await seller.acceptBlock(intent, voucher, peer);
          assert.deepEqual(seller.snapshot(), before);
        }
      };
      for (const row of [a, b, c]) {
        await buyer.beginBlocks(row);
        await seller.reserveBlocks(row, peer);
      }
      check('0', 400000n);
      await accept(blockIntent(b, 0, '80000', true));
      check('80000', 520000n);
      assert.equal(await seller.releaseUnbilled?.(c.requestId), true);
      await buyer.releaseDeclined?.(channelId, c, true);
      check('80000', 620000n);
      await accept(blockIntent(a, 0, '40000', false, '80000'));
      check('120000', 620000n);
      await accept(blockIntent(a, 1, '100000', true, '80000'));
      check('180000', 820000n);
      const closed = await seller.close();
      assert.equal(closed.chargedAtomic, '180000');
      assert.equal(closed.refundedAtomic, '820000');
      await balances(180000n);
      assert.equal(await f.balance(terms.buyer), 1820000n);
      assert.equal((await buyer.reconcile(f.observe))?.chargedAtomic, '180000');
    },
  );
}
