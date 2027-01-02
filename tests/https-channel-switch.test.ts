import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { BUYER_TRANSPORT } from '@gyblos/config/network';
import { buildPaidSellerReceipt } from '@gyblos/core/receipts';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { receiptIntervals } from '@gyblos/protocol/receipt-v3';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { windowEndpoint } from '@gyblos/transport-iroh/batch-client';

import { batchDeferred } from './support/batch-deferred';
import { receipts, setup } from './support/https-switch';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const { HTTPS, IROH } = BUYER_TRANSPORT;

for (const from of [IROH, HTTPS] as const)
  for (const to of [IROH, HTTPS] as const) {
    const options = {
      ...(from === IROH || to === IROH ? NATIVE_TEST_OPTIONS : {}),
      timeout: 30000,
    };
    void test(
      'T02 session/7 lost checkpoint from ' + from + ' via ' + to,
      { ...options, timeout: 60000 },
      async (t) => {
        const f = await setup(t, from, to, true);
        const first = await f.ask(1);
        const original = await f.row();
        f.observed.loseAck();
        await assert.rejects(f.ask(2));
        const before = await f.row();
        assert.equal(f.observed.counts().executions, 2);
        assert.equal(before.stored?.pending, true);
        assert.equal(await f.recover(), true);
        const split = f.wire.attempts.length;
        await f.restart();
        assert.equal(await f.recover(), false);
        const after = await f.row();
        assert.deepEqual(after.terms, original.terms);
        assert.equal(
          after.stored?.snapshot.channelId,
          original.stored?.snapshot.channelId,
        );
        assert.equal(after.stored?.snapshot.reservedAtomic, '0');
        assert.equal(f.rig.offers[0]!.generations(), 2);
        assert.deepEqual([...new Set(f.wire.attempts.slice(split))], [to]);
        assert.equal(first.approval.approvedAtomic, '80');
        receipts(f, 1, 80);
        assert.equal(after.stored?.pending, false);
        assert.equal(after.stored?.snapshot.cumulativeAtomic, '112');
        assert.equal(f.rig.a.seller().snapshot().cumulativeAtomic, '112');
        assert.deepEqual(f.observed.counts(), {
          executions: 2,
          attempts: 5,
          approvals: 4,
        });
        assert.deepEqual([...new Set(f.wire.attempts.slice(0, split))], [from]);
        assert.equal(await f.recover(), false);
        assert.deepEqual((await f.settle()).settlement, {
          chargedAtomic: '112',
          refundedAtomic: '9888',
        });
        assert.deepEqual(f.rig.a.calls, ['deposit', 'refund']);
        assert.deepEqual([...new Set(f.wire.attempts.slice(split))], [to]);
      },
    );
    void test(
      'T02 lost approval on ' +
        from +
        ' reconciles over ' +
        to +
        ' with one voucher and receipt pair',
      options,
      async (t) => {
        const f = await setup(t, from, to);
        f.observed.loseAck();
        assert.equal((await f.ask(1)).approval.cumulativeAtomic, '40');
        const original = await f.row();
        assert.equal(original.stored?.recoverable, true);
        assert.equal(await f.recover(), true);
        assert.deepEqual([...new Set(f.wire.attempts)], [from]);
        const split = f.wire.attempts.length;
        receipts(f, 1);
        await f.restart();
        assert.equal(await f.recover(), false);
        assert.equal(await f.recover(), false);
        const restored = await f.row();
        assert.deepEqual(restored.terms, original.terms);
        assert.equal(
          restored.stored?.snapshot.channelId,
          original.stored?.snapshot.channelId,
        );
        assert.equal(restored.stored?.snapshot.reservedAtomic, '0');
        assert.equal(restored.stored?.pending, false);
        assert.deepEqual(f.observed.counts(), {
          executions: 1,
          attempts: 2,
          approvals: 1,
        });
        assert.equal(f.rig.offers[0]!.generations(), 1);
        assert.deepEqual([...new Set(f.wire.attempts.slice(split))], [to]);
        receipts(f, 1);
        assert.equal((await f.ask(2)).approval.cumulativeAtomic, '80');
        receipts(f, 2);
        assert.deepEqual((await f.settle()).settlement, {
          chargedAtomic: '80',
          refundedAtomic: '9920',
        });
        assert.deepEqual([...new Set(f.wire.attempts.slice(split))], [to]);
        assert.equal(f.rig.offers[0]!.generations(), 2);
        assert.deepEqual(f.rig.a.calls, ['deposit', 'refund']);
      },
    );

    void test(
      'T02 interrupted output on ' +
        from +
        ' recovers by snapshot over ' +
        to +
        ' without replay',
      options,
      async (t) => {
        const f = await setup(t, from, to);
        await f.ask(1);
        const original = await f.row();
        const cancelled = batchDeferred<boolean>();
        f.rig.offers[0]!.generate(async ({ signal, onText }) => {
          assert.ok(signal && onText);
          try {
            await onText('a');
            const stop = AbortSignal.any([signal, t.signal]);
            if (!stop.aborted) await once(stop, 'abort');
            stop.throwIfAborted();
            return assert.fail('Unexpected stream continuation');
          } finally {
            cancelled.resolve(signal.aborted);
          }
        });
        let fragments = 0;
        await assert.rejects(
          f.ask(2, async (text) => {
            assert.equal(text, 'a');
            fragments++;
            f.wire.cut();
          }),
        );
        assert.equal(fragments, 1);
        assert.ok(await cancelled.promise);
        assert.equal((await f.row()).stored?.pending, true);
        assert.equal(await f.recover(), true);
        assert.deepEqual([...new Set(f.wire.attempts)], [from]);
        const split = f.wire.attempts.length;
        const snapshots = f.observed.snapshots();
        await f.restart();
        assert.equal(await f.recover(), false);
        assert.ok(f.observed.snapshots() > snapshots);
        const after = await f.row();
        assert.deepEqual(after.terms, original.terms);
        assert.equal(
          after.stored?.snapshot.channelId,
          original.stored?.snapshot.channelId,
        );
        assert.equal(after.stored?.snapshot.cumulativeAtomic, '40');
        assert.equal(after.stored?.snapshot.reservedAtomic, '0');
        assert.equal(after.stored?.pending, false);
        assert.equal(after.requestId, null);
        assert.equal(f.rig.offers[0]!.generations(), 2);
        assert.deepEqual(f.observed.counts(), {
          executions: 2,
          attempts: 1,
          approvals: 1,
        });
        receipts(f, 1);
        assert.deepEqual((await f.settle()).settlement, {
          chargedAtomic: '40',
          refundedAtomic: '9960',
        });
        assert.deepEqual([...new Set(f.wire.attempts.slice(split))], [to]);
        assert.deepEqual(f.rig.a.calls, ['deposit', 'refund']);
      },
    );
  }

for (const route of [IROH, HTTPS] as const)
  for (const split of [false, true])
    void test(
      (split
        ? 'T02 receipt v3 attributes each interleaved charge exactly once over '
        : 'T02 overlapping calls with contiguous approvals retain every receipt over ') +
        route,
      { ...(route === IROH ? NATIVE_TEST_OPTIONS : {}), timeout: 60000 },
      async (t) => {
        const f = await setup(t, route, route, true);
        await f.ask(1);
        const started = batchDeferred<void>();
        const paused = batchDeferred<void>();
        const wait = async () => {
          started.resolve();
          await paused.promise;
        };
        if (!split) {
          const engine = f.rig.offers[0]!.live.engine;
          const generate = engine.generate.bind(engine);
          t.mock.method(
            engine,
            'generate',
            async (...args: Parameters<typeof generate>) => {
              await wait();
              return generate(...args);
            },
            { times: 1 },
          );
        }
        const first = f.ask(2, split ? wait : undefined);
        try {
          await Promise.race([started.promise, first]);
          assert.equal(
            f.rig.a.seller().snapshot().cumulativeAtomic,
            split ? '112' : '80',
          );
          const second = await f.ask(3);
          assert.equal(second.approval.approvedAtomic, '80');
        } finally {
          paused.resolve();
          await first;
        }
        assert.equal(f.rig.offers[0]!.generations(), 3);
        assert.deepEqual((await f.settle()).settlement, {
          chargedAtomic: '240',
          refundedAtomic: '9760',
        });
        const ids = [1, 3, 2].map((id) => id.toString(16).padStart(32, '0'));
        assert.deepEqual(
          f.buyer.map((row) => row.context.requestId),
          ids,
        );
        assert.deepEqual(
          f.seller.map((row) => row.record.requestId),
          ids,
        );
        assert.deepEqual(
          f.buyer.map((row) => row.payment),
          f.seller.map((row) => row.payment),
        );
        const records = f.seller.map((entry) => buildPaidSellerReceipt(entry));
        assert.deepEqual(
          records.map((record) => record.version),
          [2, 2, split ? 3 : 2],
        );
        assert.deepEqual(
          records.map((record) => record.amountAtomic),
          ['80', '80', '80'],
        );
        assert.deepEqual(
          records
            .flatMap((record) => receiptIntervals(record.channel))
            .sort((a, b) => Number(BigInt(a.baseAtomic) - BigInt(b.baseAtomic)))
            .map(({ baseAtomic, cumulativeAtomic }) => [
              baseAtomic,
              cumulativeAtomic,
            ]),
          split
            ? [
                ['0', '80'],
                ['80', '112'],
                ['112', '192'],
                ['192', '240'],
              ]
            : [
                ['0', '80'],
                ['80', '160'],
                ['160', '240'],
              ],
        );
      },
    );

void test('T02 a live window refuses a changed resolved route before opening another stream', async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const n = await setup(t, HTTPS, HTTPS, true);
  const active = windowEndpoint(n.connect(HTTPS), async () => n.address);
  cleanup.defer(() => active.close());
  const alpn = [...Buffer.from(SESSION_BLOCKS.alpn)];
  const lease = await active.endpoint.connect(n.address, alpn);
  await assert.rejects(
    active.endpoint.connect({ ...n.address, httpsOrigin: undefined }, alpn),
    { code: SESSION_CODES.BINDING },
  );
  await assert.rejects(
    active.endpoint.connect({ ...n.address, id: () => n.buyerNodeId }, alpn),
    { code: SESSION_CODES.BINDING },
  );
  await assert.rejects(
    active.endpoint.connect(
      { ...n.address, directAddresses: () => ['127.0.0.1:65535'] },
      alpn,
    ),
    { code: SESSION_CODES.BINDING },
  );
  const second = await active.endpoint.connect({ ...n.address }, alpn);
  assert.equal(second.remoteId().toString(), n.sellerNodeId);
  assert.deepEqual(n.wire.attempts, [HTTPS]);
  lease.close(0n, []);
  second.close(0n, []);
});
