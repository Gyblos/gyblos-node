import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type {
  SessionRequest,
  SessionSeller,
} from '@gyblos/protocol/payment-session';

import type { batchNativeFinancial } from './batch-native';
import { channelWindow, type Charge } from './channel-ledger';

type Fixture = Pick<
  Awaited<ReturnType<typeof batchNativeFinancial>>,
  'buyer' | 'seller' | 'terms' | 'root'
>;

export { channelWindow } from './channel-ledger';

interface Line {
  entry: SessionRequest;
  cost: bigint;
  loseAck: boolean;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

function manifest(channel: string, previous: string, lines: Charge[]) {
  return JSON.stringify({
    channel,
    previous,
    lines: lines.map(({ entry, cost }) => ({ entry, cost: String(cost) })),
  });
}

async function groupRequest(
  root: string,
  channel: string,
  previous: string,
  lines: Line[],
  total: bigint,
) {
  const bytes = manifest(channel, previous, lines);
  const requestDigest = createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(root, requestDigest + '.json'), bytes, {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  return {
    requestId: requestDigest.slice(0, 32),
    requestDigest,
    maxAtomic: String(total),
  };
}

export function executionWindow(
  f: Fixture,
  slots: number,
  width = 1,
  accept: SessionSeller['accept'] = (bill, voucher, peer) =>
    f.seller().accept(bill, voucher, peer),
) {
  assert.ok(Number.isSafeInteger(width) && width > 0);

  const deposit = BigInt(f.terms.depositAtomic);
  const channel = f.buyer.snapshot().channelId;
  assert.equal(channel, f.seller().snapshot().channelId);
  const buyer = channelWindow(
    deposit,
    slots,
    join(f.root, 'buyer.sqlite'),
    channel,
  );
  const seller = channelWindow(
    deposit,
    slots,
    join(f.root, 'seller.sqlite'),
    channel,
  );
  assert.deepEqual(buyer.outstanding(), seller.outstanding());
  assert.deepEqual(buyer.summary(), seller.summary());
  const peer = f.terms.buyerNodeId;
  const pending = new Map<string, SessionRequest>();
  const preReserved = new Set<string>();
  const ready: Line[] = [];
  let running = false;
  let approvals = 0;
  let halted =
    buyer.summary().pending ||
    buyer.summary().active > 0 ||
    buyer.summary().paid !== BigInt(f.buyer.snapshot().cumulativeAtomic) ||
    seller.summary().paid !== BigInt(f.seller().snapshot().cumulativeAtomic);
  function end(id: string, cost: bigint) {
    buyer.end(id, cost);
    seller.end(id, cost);
    assert.equal(buyer.available(), seller.available());
  }
  async function approve(lines: Line[]) {
    const cost = lines.reduce((sum, line) => sum + line.cost, 0n);
    const entry =
      lines.length === 1
        ? lines[0]!.entry
        : await groupRequest(
            f.root,
            channel,
            String(buyer.summary().paid),
            lines,
            cost,
          );
    buyer.prepare(entry.requestDigest, lines);
    seller.prepare(entry.requestDigest, lines);
    if (!preReserved.delete(entry.requestId)) {
      await f.buyer.begin(entry);
      await f.seller().reserve(entry, peer);
    }
    const bill = await f.seller().finish(entry.requestId, String(cost));
    const voucher = await f.buyer.approve(bill, String(cost));
    await accept(bill, voucher, peer);
    if (lines.some((line) => line.loseAck))
      throw new Error('Synthetic ACK loss');
    await f.buyer.acknowledge(entry.requestId);
    seller.confirm(entry.requestDigest, lines.length);
    buyer.confirm(entry.requestDigest, lines.length);
    approvals++;
  }
  async function drain() {
    while (ready.length) {
      const lines = ready.splice(0, width);
      try {
        await approve(lines);
        assert.equal(buyer.available(), seller.available());
        for (const line of lines) line.resolve();
      } catch (error) {
        halted = true;
        for (const line of [...lines, ...ready.splice(0)]) line.reject(error);
      }
    }
    running = false;
  }
  return {
    async reconcile() {
      assert.ok(!running && halted);
      const lines = buyer.approval();
      assert.deepEqual(lines, seller.approval());
      assert.ok(lines.length > 0);
      const first = lines[0]!;
      const batch = first.batch;
      assert.ok(lines.every((line) => line.batch === batch));
      const previous = buyer.summary().paid;
      const total = lines.reduce((sum, line) => sum + line.cost, 0n);
      if (lines.length > 1) {
        const bytes = manifest(channel, String(previous), lines);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), batch);
        assert.equal(
          await readFile(join(f.root, batch + '.json'), 'utf8'),
          bytes,
        );
      } else assert.equal(first.entry.requestDigest, batch);
      const recovery = await f.buyer.recoverApproval();
      assert.ok(recovery);
      const { bill, voucher } = recovery;
      assert.equal(bill.requestDigest, batch);
      assert.equal(
        bill.requestId,
        lines.length === 1 ? first.entry.requestId : batch.slice(0, 32),
      );
      assert.equal(
        bill.maxAtomic,
        lines.length === 1 ? first.entry.maxAtomic : String(total),
      );
      assert.equal(bill.chargedAtomic, String(total));
      assert.equal(bill.cumulativeAtomic, String(previous + total));
      assert.equal(voucher.channelId, channel);
      await accept(bill, voucher, peer);
      await f.buyer.acknowledge(bill.requestId);
      assert.equal(f.buyer.snapshot().cumulativeAtomic, bill.cumulativeAtomic);
      assert.equal(
        f.seller().snapshot().cumulativeAtomic,
        bill.cumulativeAtomic,
      );
      seller.confirm(batch, lines.length);
      buyer.confirm(batch, lines.length);
      halted = buyer.size() !== 0;
    },
    close() {
      assert.ok(!running);
      buyer.close();
      seller.close();
    },
    available: buyer.available,
    approvals: () => approvals,
    active: buyer.size,
    admit(request: SessionRequest) {
      if (halted || !buyer.admit(request)) return false;
      assert.ok(seller.admit(request));
      pending.set(request.requestId, request);
      return true;
    },
    async reserve(id: string) {
      assert.ok(width === 1 && !halted && !preReserved.has(id));
      const entry = pending.get(id);
      assert.ok(entry);
      try {
        await f.buyer.begin(entry);
        await f.seller().reserve(entry, peer);
        preReserved.add(id);
      } catch (error) {
        halted = true;
        throw error;
      }
    },
    async cancelBeforeDispatch(id: string) {
      const entry = pending.get(id);
      assert.ok(entry && preReserved.has(id) && !running && !halted);
      pending.delete(id);
      try {
        assert.equal(await f.seller().releaseUnbilled?.(id), true);
        assert.ok(f.buyer.releaseDeclined);
        await f.buyer.releaseDeclined(channel, entry, true);
        preReserved.delete(id);
        end(id, 0n);
      } catch (error) {
        halted = true;
        throw error;
      }
    },
    complete(id: string, cost: bigint, loseAck = false) {
      const entry = pending.get(id);
      assert.ok(entry);
      assert.ok(cost >= 0n && cost <= BigInt(entry.maxAtomic));
      pending.delete(id);
      if (cost === 0n) {
        assert.ok(!preReserved.has(id));
        end(id, cost);
        return Promise.resolve();
      }
      if (halted) return Promise.reject(new Error('Unresolved channel'));
      return new Promise<void>((resolve, reject) => {
        ready.push({ entry, cost, loseAck, resolve, reject });
        if (!running) {
          running = true;
          queueMicrotask(() => {
            void drain();
          });
        }
      });
    },
  };
}
