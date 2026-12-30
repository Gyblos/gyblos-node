import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from '../support/batch-session';
import { blockIntent } from '../support/session-block-intent';

void test(
  'F05 compact a wide channel, restart with 500 independent holds and drain in reverse',
  { timeout: 420000 },
  async (t) => {
    const width = 500;
    const f = await sessionRig({
      maxInFlight: width,
      depositAtomic: '1000000',
    });
    const peer = f.terms.buyerNodeId;
    let buyer = f.buyer;
    let seller = f.seller();
    t.after(async () => {
      await buyer.dispose();
      await seller.dispose();
    });
    const { channelId } = await seller.open(await buyer.open());
    const samples: number[] = [];
    const baseline = process.memoryUsage().heapUsed;
    for (let index = 1; index <= width; index++) {
      const start = performance.now();
      const row = f.request(index, '100');
      await Promise.all([
        buyer.beginBlocks(row),
        seller.reserveBlocks(row, peer),
      ]);
      samples.push(performance.now() - start);
      if ([128, 129, 500].includes(index)) {
        for (const side of [buyer, seller])
          assert.equal(side.snapshot().reservedAtomic, String(index * 100));
        t.diagnostic(
          JSON.stringify({
            holds: index,
            bytes: (await stat(f.buyerOptions.paths.state)).size,
            heapGrowth: process.memoryUsage().heapUsed - baseline,
          }),
        );
      }
    }
    samples.sort((a, b) => a - b);
    t.diagnostic(
      JSON.stringify({
        p50: samples[249],
        p95: samples[474],
        p99: samples[494],
      }),
    );
    const extra = f.request(width + 1);
    await assert.rejects(buyer.beginBlocks(extra), {
      code: SESSION_CODES.BUSY,
    });
    await assert.rejects(seller.reserveBlocks(extra, peer), {
      code: SESSION_CODES.BUSY,
    });
    await buyer.dispose();
    await seller.dispose();
    buyer = await createBatchBuyer(f.buyerOptions);
    seller = await createBatchSeller(f.sellerOptions);
    for (const side of [buyer, seller])
      assert.equal(side.snapshot().reservedAtomic, '50000');
    for (let index = width; index > 0; index--) {
      const row = f.request(index, '100');
      assert.ok(await seller.releaseUnbilled?.(row.requestId));
      await buyer.releaseDeclined?.(channelId, row, true);
      for (const side of [buyer, seller])
        assert.equal(side.snapshot().reservedAtomic, String((index - 1) * 100));
    }
    for (const paths of [f.buyerOptions.paths, f.sellerOptions.paths])
      assert.ok(
        (await stat(paths.state)).size < BATCH_SESSION_DEFAULTS.stateBytes,
      );
    await buyer.beginBlocks(extra);
    await seller.reserveBlocks(extra, peer);
    assert.ok(await seller.releaseUnbilled?.(extra.requestId));
    await buyer.releaseDeclined?.(channelId, extra, true);
    assert.equal((await seller.close()).refundedAtomic, '1000000');
  },
);

void test(
  'F05 folding terminal bills preserves pending signed proof across a wide restart',
  { timeout: 240000 },
  async (t) => {
    const f = await sessionRig({ maxInFlight: 129, depositAtomic: '1000000' });
    let buyer = f.buyer;
    let seller = f.seller();
    t.after(async () => {
      await buyer.dispose();
      await seller.dispose();
    });
    const peer = f.terms.buyerNodeId;
    const { channelId } = await seller.open(await buyer.open(undefined, true));
    for (let index = 1; index <= 129; index++) {
      const request = f.request(index, '100');
      await buyer.beginBlocks(request);
      await seller.reserveBlocks(request, peer);
    }
    for (let index = 1; index <= 65; index++) {
      const intent = blockIntent(
        f.request(index, '100'),
        0,
        '10',
        true,
        String((index - 1) * 10),
      );
      await seller.checkpoint(intent);
      await seller.acceptBlock(
        intent,
        await buyer.approveBlock(intent, '10'),
        peer,
      );
      await buyer.acknowledgeBlock(intent);
    }
    const added = f.request(130, '100');
    await buyer.beginBlocks(added);
    await seller.reserveBlocks(added, peer);
    await assert.rejects(buyer.beginBlocks(f.request(1, '100')), {
      code: SESSION_CODES.BINDING,
    });
    const last = blockIntent(f.request(66, '100'), 0, '10', true, '650');
    await seller.checkpoint(last);
    const voucher = await buyer.approveBlock(last, '10');
    await buyer.dispose();
    await seller.dispose();
    buyer = await createBatchBuyer(f.buyerOptions);
    seller = await createBatchSeller(f.sellerOptions);
    const recovered = await buyer.recoverBlockApproval();
    assert.ok(recovered);
    assert.deepEqual(recovered.voucher, voucher);
    await seller.acceptBlock(last, voucher, peer);
    await buyer.acknowledgeBlock(last);
    for (let index = 67; index <= 130; index++) {
      const row = f.request(index, '100');
      assert.ok(await seller.releaseUnbilled?.(row.requestId));
      await buyer.releaseDeclined?.(channelId, row, true);
    }
    assert.deepEqual(buyer.snapshot(), seller.snapshot());
    assert.equal(buyer.snapshot().reservedAtomic, '0');
    assert.equal((await seller.close()).chargedAtomic, '660');
  },
);

for (const width of [32, 500])
  void test(
    'F05 sustain 500 signed terminal approvals with a rolling ' +
      String(width) +
      '-request window',
    { timeout: 420000 },
    async (t) => {
      const total = 500;
      const f = await sessionRig({
        maxInFlight: width,
        depositAtomic: '1000000',
      });
      t.after(f.dispose);
      await f.open();
      const buyer = f.buyer;
      const seller = f.seller();
      const peer = f.terms.buyerNodeId;
      const samples: number[] = [];
      const waits: number[] = [];
      const ready: number[] = [];
      let depth = 0;
      let sampledBytes = 0;
      const started = performance.now();
      const baseline = process.memoryUsage().heapUsed;
      let peak = baseline;
      let largest = 0;
      async function hold(index: number) {
        const request = f.request(index, '100');
        await buyer.beginBlocks(request);
        await seller.reserveBlocks(request, peer);
        ready.push(performance.now());
        depth = Math.max(depth, ready.length);
      }
      for (let index = 1; index <= width; index++) await hold(index);
      const first = performance.now();
      for (let index = 1; index <= total; index++) {
        const intent = blockIntent(
          f.request(width === total ? total - index + 1 : index, '100'),
          0,
          '10',
          true,
          String((index - 1) * 10),
        );
        const start = performance.now();
        const queued = width === total ? ready.pop() : ready.shift();
        assert.ok(queued !== undefined);
        waits.push(start - queued);
        await seller.checkpoint(intent);
        const voucher = await buyer.approveBlock(intent, '10');
        await seller.acceptBlock(intent, voucher, peer);
        await buyer.acknowledgeBlock(intent);
        samples.push(performance.now() - start);
        if (index + width <= total) await hold(index + width);
        for (const side of [buyer, seller]) {
          assert.equal(
            side.snapshot().reservedAtomic,
            String(Math.min(width, total - index) * 100),
          );
          assert.equal(side.snapshot().cumulativeAtomic, String(index * 10));
        }
        peak = Math.max(peak, process.memoryUsage().heapUsed);
        for (const paths of [f.buyerOptions.paths, f.sellerOptions.paths]) {
          const size = (await stat(paths.state)).size;
          largest = Math.max(largest, size);
          sampledBytes += size;
        }
      }
      const ended = performance.now();
      assert.equal(depth, width);
      assert.equal(ready.length, 0);
      samples.sort((a, b) => a - b);
      waits.sort((a, b) => a - b);
      t.diagnostic(
        JSON.stringify({
          signed: samples.length,
          width,
          peakReady: depth,
          readyWaitMs: { p50: waits[249], p95: waits[474], p99: waits[494] },
          includingSetupPerSecond: (total * 1000) / (ended - started),
          fromFirstCheckpointPerSecond: (total * 1000) / (ended - first),
          sampledJournalBytes: sampledBytes,
          bytes: largest,
          heapGrowth: peak - baseline,
          p50: samples[249],
          p95: samples[474],
          p99: samples[494],
        }),
      );
      assert.ok(largest < BATCH_SESSION_DEFAULTS.stateBytes);
      const settlement = await seller.close();
      assert.equal(settlement.chargedAtomic, '5000');
      assert.equal(settlement.refundedAtomic, '995000');
    },
  );
