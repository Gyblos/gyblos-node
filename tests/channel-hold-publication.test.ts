import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function setup(t: TestContext, width = 32) {
  const f = await sessionRig({ maxInFlight: width, depositAtomic: '2000' });
  t.after(async () => {
    await f.dispose();
    await fs.rm(f.root, { recursive: true, force: true });
  });
  const seller = f.seller();
  await seller.open(await f.buyer.open(undefined, true));
  return { ...f, peer: f.terms.buyerNodeId, host: seller };
}

function writes(t: TestContext, file: string, cut?: 'before' | 'after') {
  const rename = fs.rename;
  let count = 0;
  const mock = t.mock.method(
    fs,
    'rename',
    async (...args: Parameters<typeof fs.rename>) => {
      if (String(args[1]) !== file) return rename(...args);
      count++;
      if (cut === 'before') throw new Error('before');
      await rename(...args);
      if (cut === 'after') throw new Error('after');
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return () => count;
}

for (const role of ['buyer', 'seller'] as const) {
  void test(
    'H64 ' +
      role +
      ' publishes 32 adjacent holds in two durable groups with no early grant',
    async (t) => {
      const f = await setup(t);
      const side = role === 'buyer' ? f.buyer : f.host;
      const count = writes(
        t,
        role === 'buyer'
          ? f.buyerOptions.paths.state
          : f.sellerOptions.paths.state,
      );
      const pending = Array.from({ length: 32 }, (_, i) => {
        const request = f.request(i + 1, '10');
        const grant =
          role === 'buyer'
            ? f.buyer.beginBlocks(request)
            : f.host.reserveBlocks(request, f.peer);
        return grant.then((value) => {
          assert.equal(value.fresh, true);
          assert.ok(count() >= Math.ceil((i + 1) / 16));
          assert.ok(Number(side.snapshot().reservedAtomic) >= (i + 1) * 10);
        });
      });
      assert.equal(side.snapshot().reservedAtomic, '0');
      await Promise.all(pending);
      assert.equal(count(), 2);
      assert.equal(side.snapshot().reservedAtomic, '320');
      assert.equal(side.snapshot().cumulativeAtomic, '0');
    },
  );
  for (const cut of ['before', 'after'] as const)
    void test(
      'H64 a ' +
        role +
        ' publication interrupted ' +
        cut +
        ' rename grants none and reopens all or none',
      async (t) => {
        const f = await setup(t);
        const count = writes(
          t,
          role === 'buyer'
            ? f.buyerOptions.paths.state
            : f.sellerOptions.paths.state,
          cut,
        );
        const rows = Array.from({ length: 8 }, (_, i) =>
          f.request(i + 1, '10'),
        );
        const results = await Promise.allSettled(
          rows.map((r) =>
            role === 'buyer'
              ? f.buyer.beginBlocks(r)
              : f.host.reserveBlocks(r, f.peer),
          ),
        );
        for (const result of results) {
          assert.equal(result.status, 'rejected');
          assert.equal(result.reason.code, SESSION_CODES.UNAVAILABLE);
        }
        assert.equal(count(), 1);
        if (role === 'buyer') await f.buyer.dispose();
        else await f.restart();
        const reopened =
          role === 'buyer'
            ? await createBatchBuyer(f.buyerOptions)
            : f.seller();
        try {
          assert.equal(
            reopened.snapshot().reservedAtomic,
            cut === 'before' ? '0' : '80',
          );
          assert.equal(reopened.snapshot().cumulativeAtomic, '0');
        } finally {
          if (role === 'buyer') await reopened.dispose();
        }
      },
    );
}

void test('H64 a rejected hold and a duplicate cannot consume a sibling’s budget or admission', async (t) => {
  const { buyer, host, request, peer } = await setup(t);
  const first = request(1, '800');
  const last = request(3, '1200');
  const expected = [true, false, SESSION_CODES.LIMIT, true];
  const calls = [first, first, request(2, '1300'), last];
  const groups = await Promise.all([
    Promise.allSettled(calls.map((r) => buyer.beginBlocks(r))),
    Promise.allSettled(calls.map((r) => host.reserveBlocks(r, peer))),
  ]);
  for (const results of groups) {
    assert.deepEqual(
      results.map((r) =>
        r.status === 'fulfilled' ? r.value.fresh : r.reason.code,
      ),
      expected,
    );
  }
  assert.deepEqual(buyer.snapshot(), host.snapshot());
  assert.equal(buyer.snapshot().reservedAtomic, '2000');
  const intent = blockIntent(last, 0, '100', true);
  await host.checkpoint(intent);
  await host.acceptBlock(intent, await buyer.approveBlock(intent, '100'), peer);
  await buyer.acknowledgeBlock(intent);
  assert.equal(buyer.snapshot().reservedAtomic, '800');
  assert.deepEqual(buyer.snapshot(), host.snapshot());
});

void test('H64 an invalid journal row is rolled back before checking the next hold', async (t) => {
  const { buyer, request } = await setup(t);
  const results = await Promise.allSettled([
    buyer.beginBlocks(request(1, '500')),
    buyer.beginBlocks(request(2, '1000'), 'invalid'),
    buyer.beginBlocks(request(3, '1500')),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected', 'fulfilled'],
  );
  assert.equal(buyer.snapshot().reservedAtomic, '2000');
});

void test('H64 a checkpoint between two reservations is a FIFO barrier', async (t) => {
  const { host, peer, request } = await setup(t);
  const first = request(1);
  const results = await Promise.allSettled([
    host.reserveBlocks(first, peer),
    host.checkpoint(blockIntent(first, 0, '30', true)),
    host.reserveBlocks(request(2), peer),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'fulfilled', 'rejected'],
  );
  assert.equal(host.snapshot().reservedAtomic, '200');
});

async function withVerification(
  f: Awaited<ReturnType<typeof setup>>,
  check: (sequence: number) => Promise<void>,
) {
  const create = f.sellerOptions.facilitator;
  let sequence = 0;
  f.sellerOptions.facilitator = async (...args) => {
    const service = await create(...args);
    return {
      ...service,
      async verify(...input: Parameters<typeof service.verify>) {
        await check(++sequence);
        return service.verify(...input);
      },
    };
  };
  await f.restart();
  return f.seller();
}

void test('H72 independent checks overlap but admission follows arrival order', async (t) => {
  const f = await setup(t);
  const second = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const host = await withVerification(f, async (n) => {
    if (n === 1) await resume.promise;
    if (n === 2) second.resolve();
  });
  const results = Promise.allSettled([
    host.reserveBlocks(f.request(1, '1500'), f.peer),
    host.reserveBlocks(f.request(2, '1200'), f.peer),
  ]);
  try {
    assert.equal(
      await Promise.race([
        second.promise.then(() => true),
        delay(1500, false, { ref: false }),
      ]),
      true,
    );
    assert.equal(host.snapshot().reservedAtomic, '0');
  } finally {
    resume.resolve();
    await results;
  }
  assert.deepEqual(
    (await results).map((r) => r.status),
    ['fulfilled', 'rejected'],
  );
  assert.equal(host.snapshot().reservedAtomic, '1500');
});

void test('H72 a chain read that expires during verification cannot authorize a group', async (t) => {
  const f = await setup(t);
  const host = await withVerification(f, async (n) => {
    if (n === 2) f.time(f.now() + BATCH_SESSION_DEFAULTS.chainStaleMs + 1);
  });
  const results = await Promise.allSettled([
    host.reserveBlocks(f.request(1), f.peer),
    host.reserveBlocks(f.request(2), f.peer),
  ]);
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.code, SESSION_CODES.UNAVAILABLE);
  }
  assert.equal(host.snapshot().reservedAtomic, '0');
});

void test('H73 publication failure cannot overwrite an individual limit rejection', async (t) => {
  const f = await setup(t);
  const count = writes(t, f.buyerOptions.paths.state, 'before');
  const results = await Promise.allSettled([
    f.buyer.beginBlocks(f.request(1, '2100')),
    f.buyer.beginBlocks(f.request(2, '1000')),
  ]);
  assert.equal(count(), 1);
  assert.deepEqual(
    results.map((r) => (r.status === 'rejected' ? r.reason.code : r.status)),
    [SESSION_CODES.LIMIT, SESSION_CODES.UNAVAILABLE],
  );
  assert.equal(f.buyer.snapshot().reservedAtomic, '0');
});

void test('H73 a refused peer keeps its own error when a sibling write fails', async (t) => {
  const f = await setup(t);
  const count = writes(t, f.sellerOptions.paths.state, 'before');
  const results = await Promise.allSettled([
    f.host.reserveBlocks(f.request(1), f.peer + 'other'),
    f.host.reserveBlocks(f.request(2), f.peer),
  ]);
  assert.equal(count(), 1);
  assert.deepEqual(
    results.map((r) => (r.status === 'rejected' ? r.reason.code : r.status)),
    [SESSION_CODES.BINDING, SESSION_CODES.UNAVAILABLE],
  );
  assert.equal(f.host.snapshot().reservedAtomic, '0');
});
