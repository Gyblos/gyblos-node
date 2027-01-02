import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { channelWindow, executionWindow } from '../support/channel-concurrency';
import { channelControl, CONCURRENT_ALPN } from '../support/channel-control';
import { endpoint, within } from '../support/native-fixture';
import { NATIVE_TEST_OPTIONS } from '../support/native-runtime';

function request(index: number, maxAtomic = '200000') {
  return {
    requestId: index.toString(16).padStart(32, '0'),
    requestDigest: index.toString(16).padStart(64, '0'),
    maxAtomic,
  };
}

async function opened(
  t: TestContext,
  buyerNodeId = '12'.repeat(32),
  sellerNodeId = '34'.repeat(32),
) {
  t.mock.method(Date, 'now', () => 1800000000000);
  const f = await batchNativeFinancial(
    Date.now,
    {
      buyerNodeId,
      sellerNodeId,
    },
    { signers: { funds: 2000000n }, depositAtomic: '1000000' },
  );
  t.after(() => f.dispose());
  const before = f.vm.sends();
  await f.seller().open(await f.buyer.open());
  assert.equal(f.vm.sends(), before + 1);
  return f;
}
void test('channel lab: B can complete before A', async (t) => {
  const f = await opened(t);
  const work = executionWindow(f, 3);
  t.after(() => work.close());
  for (const entry of [request(1, '300000'), request(2), request(3, '100000')])
    assert.ok(work.admit(entry));
  assert.equal(work.available(), 400000n);
  await work.complete(request(2).requestId, 80000n);
  assert.equal(work.available(), 520000n);
  assert.equal(f.buyer.snapshot().cumulativeAtomic, '80000');
  await work.complete(request(3).requestId, 0n);
  assert.equal(work.available(), 620000n);
  assert.equal(work.active(), 1);
  await work.complete(request(1).requestId, 100000n);
  assert.equal(work.available(), 820000n);
  const settlement = await f.seller().close();
  assert.equal(settlement.chargedAtomic, '180000');
  assert.equal(settlement.refundedAtomic, '820000');
  assert.deepEqual(await f.observe(settlement.channelId), settlement);
});

void test('channel lab: native session still refuses overlapping financial operations', async (t) => {
  const f = await opened(t);
  await f.buyer.begin(request(1));
  await assert.rejects(f.buyer.begin(request(2)), { code: SESSION_CODES.BUSY });
});

void test('channel lab: a missing ACK halts admission and queued payments until recovery', async (t) => {
  const f = await opened(t);
  const work = executionWindow(f, 3);
  t.after(() => work.close());
  assert.ok(work.admit(request(1)));
  assert.ok(work.admit(request(2)));
  const lost = work.complete(request(2).requestId, 80000n, true);
  const queued = work.complete(request(1).requestId, 100000n);
  await Promise.all([
    assert.rejects(lost, /Synthetic ACK loss/),
    assert.rejects(queued),
  ]);
  assert.equal(work.available(), 600000n);
  assert.equal(work.admit(request(3)), false);
  await f.restart();
  await f.restartBuyer();
  const recovered = await f.buyer.recoverApproval();
  assert.ok(recovered);
  assert.equal(recovered.bill.requestId, request(2).requestId);
  await f
    .seller()
    .accept(recovered.bill, recovered.voucher, f.terms.buyerNodeId);
  await f.buyer.acknowledge(recovered.bill.requestId);
  assert.equal(await f.buyer.recoverApproval(), undefined);
  assert.equal(f.seller().snapshot().cumulativeAtomic, '80000');
  assert.equal(f.buyer.snapshot().cumulativeAtomic, '80000');
});

void test('channel lab: slot and money ceilings remain independent at 1 through 500', (t) => {
  for (const slots of [1, 2, 8, 16, 32, 128, 200, 500]) {
    const window = channelWindow(1000000n, slots);
    t.after(() => window.close());
    for (let i = 1; i <= slots; i++)
      assert.ok(window.admit(request(i, '1000')));
    assert.equal(window.admit(request(slots + 1, '1')), false);
    const lines = Array.from({ length: slots }, (_, i) => ({
      entry: request(i + 1, '1000'),
      cost: 1n,
    }));
    window.prepare('verified', lines);
    window.confirm('verified', slots);
    assert.equal(window.available(), 1000000n - BigInt(slots));
    assert.equal(window.size(), 0);
    assert.equal(window.admit(request(1, '1000')), false);
  }
  const window = channelWindow(1000000n, 3);
  t.after(() => window.close());
  assert.ok(window.admit(request(1, '600000')));
  assert.equal(window.admit(request(2, '600000')), false);
  assert.ok(window.admit(request(2, '400000')));
  assert.equal(window.admit(request(3, '1')), false);
});

for (const slots of [5, 32, 128, 200, 500])
  void test(
    `channel lab: ${slots} native Iroh streams feed a single SDK channel`,
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const protocol = CONCURRENT_ALPN;
      const seller = await endpoint(undefined, [protocol]);
      t.after(() => seller.close());
      const buyer = await endpoint(undefined, [protocol]);
      t.after(() => buyer.close());
      const f = await opened(t, buyer.id().toString(), seller.id().toString());
      const sends = f.vm.sends();
      const width =
        slots === 5 || process.env.GYBLOS_LAB_SINGLE_APPROVALS === '1' ? 1 : 32;

      const [client, server] = await within(
        Promise.all([
          buyer.connect(seller.addr(), [...Buffer.from(protocol)]),
          (async () => {
            const incoming = await seller.acceptNext();
            assert.ok(incoming);
            return (await incoming.accept()).connect();
          })(),
        ]),
      );
      assert.equal(server.remoteId().toString(), f.terms.buyerNodeId);
      assert.equal(client.remoteId().toString(), f.terms.sellerNodeId);
      const control = await channelControl(
        client,
        server,
        f.seller(),
        f.terms,
        500,
        slots,
      );
      assert.equal(control.slots, slots);
      const work = executionWindow(f, control.slots, width, control.accept);
      t.after(() => work.close());
      async function start(i: number) {
        const entry = request(i, slots === 5 ? '200000' : '1000');
        const outgoing = await client.openBi();
        await outgoing.send.writeAll([...Buffer.from(entry.requestId)]);
        await outgoing.send.finish();
        const incoming = await server.acceptBi();
        const id = Buffer.from(await incoming.recv.readToEnd(64)).toString();
        assert.equal(id, entry.requestId);
        assert.ok(work.admit(entry));
        return {
          async answer(cost: bigint) {
            await incoming.send.writeAll([...Buffer.from(String(cost))]);
            await incoming.send.finish();
            const received = Buffer.from(
              await outgoing.recv.readToEnd(32),
            ).toString();
            assert.equal(received, String(cost));
            await work.complete(id, BigInt(received));
          },
          async cancel() {
            await outgoing.recv.stop(1n);
            assert.equal(await incoming.send.stopped(), 1);
            await work.complete(id, 0n);
          },
          async fail() {
            await incoming.send.reset(2n);
            await assert.rejects(outgoing.recv.readToEnd(32));
            await work.complete(id, 0n);
          },
        };
      }
      const a = await within(start(1));
      const b = await within(start(2));
      const c = await within(start(3));
      const d = await within(start(4));
      const e = await within(start(5));
      const others = [];
      for (let i = 6; i <= slots; i++) others.push(await within(start(i)));
      assert.equal(work.active(), slots);
      const amount = slots === 5 ? 80000n : 400n;
      const second = slots === 5 ? 20000n : 200n;
      const total = 2n * amount + second + BigInt(others.length) * 300n;
      const startMs = performance.now();
      await within(
        Promise.all([
          b.answer(amount),
          c.cancel(),
          d.fail(),
          e.answer(second),
          ...others.map((stream) => stream.answer(300n)),
        ]),
        90000,
      );
      assert.equal(work.active(), 1);
      assert.equal(
        f.seller().snapshot().cumulativeAtomic,
        String(total - amount),
      );
      await within(a.answer(amount));
      t.diagnostic(
        `${slots - 2} charges in ${work.approvals()} approvals in ${Math.round(performance.now() - startMs)} ms`,
      );
      assert.equal(work.available(), 1000000n - total);
      assert.equal(work.active(), 0);
      assert.equal(f.vm.sends(), sends);
      const result = await control.close();
      assert.equal(result.chargedAtomic, String(total));
      assert.equal(result.refundedAtomic, String(1000000n - total));
      assert.deepEqual(await f.observe(result.channelId), result);
    },
  );

void test('channel lab: only ready work shares an approval and each charge stays attributable', async (t) => {
  const f = await opened(t);
  const work = executionWindow(f, 5, 2);
  t.after(() => work.close());
  for (let i = 1; i <= 5; i++) assert.ok(work.admit(request(i)));
  await Promise.all(
    [2, 3, 4, 5].map((i) =>
      work.complete(request(i).requestId, BigInt(i * 100)),
    ),
  );
  assert.equal(work.active(), 1);
  assert.equal(work.available(), 798600n);
  assert.equal(f.buyer.snapshot().cumulativeAtomic, '1400');
  assert.equal(work.approvals(), 2);
  await work.complete(request(1).requestId, 100n);
  assert.equal(work.approvals(), 3);
  const result = await f.seller().close();
  assert.equal(result.chargedAtomic, '1500');
  assert.deepEqual(await f.observe(result.channelId), result);
});

void test('channel lab: recover the exact charges of a grouped approval after ACK loss', async (t) => {
  const f = await opened(t);
  const work = executionWindow(f, 3, 2);
  t.after(() => work.close());
  for (let i = 1; i <= 3; i++) assert.ok(work.admit(request(i)));
  const charges = [
    { entry: request(2), cost: '80000' },
    { entry: request(3), cost: '5000' },
  ];
  await Promise.all(
    charges.map(({ entry, cost }) =>
      assert.rejects(
        work.complete(entry.requestId, BigInt(cost), true),
        /Synthetic ACK loss/,
      ),
    ),
  );
  await f.restart();
  await f.restartBuyer();
  const recovered = await f.buyer.recoverApproval();
  assert.ok(recovered);
  const path = join(f.root, recovered.bill.requestDigest + '.json');
  const manifest = await readFile(path, 'utf8');
  assert.equal(
    createHash('sha256').update(manifest).digest('hex'),
    recovered.bill.requestDigest,
  );
  assert.equal(
    manifest,
    JSON.stringify({
      channel: f.buyer.snapshot().channelId,
      previous: '0',
      lines: charges,
    }),
  );
  assert.equal(recovered.bill.chargedAtomic, '85000');
  assert.equal(f.seller().snapshot().cumulativeAtomic, '85000');
  await f
    .seller()
    .accept(recovered.bill, recovered.voucher, f.terms.buyerNodeId);
  await f.buyer.acknowledge(recovered.bill.requestId);
  assert.equal(f.seller().snapshot().cumulativeAtomic, '85000');
  assert.equal(await f.buyer.recoverApproval(), undefined);
});

void test('channel lab: reopen preserves charges, unfinished holds and duplicate protection', async (t) => {
  const f = await opened(t);
  const first = executionWindow(f, 3);
  t.after(() => first.close());
  assert.ok(first.admit(request(1)));
  assert.ok(first.admit(request(2)));
  await first.complete(request(2).requestId, 80000n);
  await f.restartBuyer();
  await f.restart();
  const reopened = executionWindow(f, 3);
  t.after(() => reopened.close());
  assert.equal(reopened.available(), 720000n);
  assert.equal(reopened.active(), 1);
  assert.equal(reopened.admit(request(2)), false);
  assert.equal(reopened.admit(request(1)), false);
  assert.equal(reopened.admit(request(3, '720001')), false);
});

void test('channel lab: recovered group is accounted once after both owners restart', async (t) => {
  const f = await opened(t);
  const before = executionWindow(f, 2, 2);
  assert.ok(before.admit(request(1)));
  assert.ok(before.admit(request(2)));
  await Promise.all(
    [1, 2].map((i) =>
      assert.rejects(
        before.complete(request(i).requestId, BigInt(i * 1000), true),
        /ACK loss/,
      ),
    ),
  );
  before.close();
  await f.restartBuyer();
  await f.restart();
  const after = executionWindow(f, 2, 2);
  assert.equal(after.admit(request(3)), false);
  await after.reconcile();
  assert.equal(after.available(), 997000n);
  assert.equal(after.active(), 0);
  assert.ok(after.admit(request(3)));
  await after.complete(request(3).requestId, 100n);
  assert.equal(f.buyer.snapshot().cumulativeAtomic, '3100');
  assert.equal(f.seller().snapshot().cumulativeAtomic, '3100');
  after.close();
});
