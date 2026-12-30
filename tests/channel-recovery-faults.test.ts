import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  createBatchBuyer,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { ENGINE_KINDS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { writePrivateFile } from '@gyblos/runtime/private-file';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function tracked(t: TestContext) {
  const rig = await sessionRig({ maxInFlight: 2 });
  t.after(rig.dispose);
  const { payer } = rig.buyerOptions;
  let signs = 0;
  const options = {
    ...rig.buyerOptions,
    payer: {
      address: payer.address,
      signTransactions: payer.signTransactions.bind(payer),
      signMessages: async (...args: Parameters<typeof payer.signMessages>) => {
        signs++;
        return payer.signMessages(...args);
      },
    },
  };
  await rig.open();
  await rig.buyer.dispose();
  return { rig, options, signs: () => signs };
}

void test('R03 one recovering owner signs, stale handles and contenders cannot sign or overwrite the approval', async (t) => {
  const { rig, options, signs } = await tracked(t);
  const recover = () => createBatchBuyer(options);
  const contenders = await Promise.allSettled([recover(), recover()]);
  const owners = contenders.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  );
  t.after(async () => {
    for (const owner of owners) await owner.dispose();
  });
  assert.equal(owners.length, 1);
  const owner = owners[0]!;
  const seller = rig.seller();
  const peer = rig.terms.buyerNodeId;
  const request = rig.request(1);
  await owner.beginBlocks(request);
  await seller.reserveBlocks(request, peer);
  const intent = blockIntent(request, 0, '30', true);
  await seller.checkpoint(intent);
  const voucher = await owner.approveBlock(intent, '30');
  assert.equal(signs(), 1);
  await assert.rejects(recover());
  await assert.rejects(rig.buyer.beginBlocks(rig.request(2)));
  assert.equal(signs(), 1);
  assert.equal(
    (await inspectBatchSession(options.paths))?.snapshot.cumulativeAtomic,
    '30',
  );
  await seller.acceptBlock(intent, voucher, peer);
  await owner.acknowledgeBlock(intent);
  assert.equal((await seller.close()).chargedAtomic, '30');
  assert.equal(signs(), 1);
});

void test('R03 restoring a stale local snapshot while an owner holds the path fences both signers', async (t) => {
  const { rig, options, signs } = await tracked(t);
  const { state, lock } = options.paths;
  const owner = await createBatchBuyer(options);
  const staleState = await fs.readFile(state, 'utf8');
  const staleLock = await fs.readFile(lock, 'utf8');
  const request = rig.request(1);
  const intent = blockIntent(request, 0, '30', true);
  await owner.beginBlocks(request);
  await rig.seller().reserveBlocks(request, rig.terms.buyerNodeId);
  await rig.seller().checkpoint(intent);
  assert.equal(owner.snapshot().reservedAtomic, '200');
  await writePrivateFile(state, staleState, BATCH_SESSION_DEFAULTS.stateBytes);
  await writePrivateFile(lock, staleLock, BATCH_SESSION_DEFAULTS.stateBytes);
  try {
    const attempts = await Promise.allSettled([
      owner.approveBlock(intent, '30'),
      createBatchBuyer(options),
    ]);
    assert.deepEqual(
      attempts.map((attempt) => attempt.status),
      ['rejected', 'rejected'],
    );
    assert.equal(signs(), 0);
    assert.ok((await fs.readFile(state, 'utf8')) === staleState);
    assert.equal(rig.seller().snapshot().reservedAtomic, '200');
    assert.equal(rig.seller().snapshot().cumulativeAtomic, '0');
  } finally {
    await assert.rejects(owner.dispose());
  }
});

async function openPair(t: TestContext) {
  const setup = await tracked(t);
  const { rig, options } = setup;
  const buyer = await createBatchBuyer(options);
  t.after(() => buyer.dispose());
  const seller = rig.seller();
  const peer = rig.terms.buyerNodeId;
  for (const request of [rig.request(1), rig.request(2)]) {
    await buyer.beginBlocks(request);
    await seller.reserveBlocks(request, peer);
  }
  const a = blockIntent(rig.request(1), 0, '30', true);
  const b = blockIntent(rig.request(2), 0, '40', true);
  await seller.checkpoint(a);
  return { ...setup, buyer, seller, peer, a, b };
}

for (const fault of ['EIO', 'ENOSPC'] as const)
  void test(
    'R04 ' +
      fault +
      ' at durable intent publication stops both channel writers before signing',
    async (t) => {
      const { buyer, seller, options, signs, a, b } = await openPair(t);
      const before = await fs.readFile(options.paths.state);
      let injections = 0;
      const rename = fs.rename;
      t.mock.method(
        fs,
        'rename',
        async (...args: Parameters<typeof fs.rename>) => {
          if (String(args[1]) === options.paths.state) {
            injections++;
            throw Object.assign(new Error('Synthetic journal fault'), {
              code: fault,
            });
          }
          return rename(...args);
        },
      );
      syncBuiltinESMExports();
      try {
        await assert.rejects(buyer.approveBlock(a, '30'), {
          code: SESSION_CODES.UNAVAILABLE,
        });
        await assert.rejects(buyer.approveBlock(b, '40'), {
          code: SESSION_CODES.UNAVAILABLE,
        });
        assert.equal(injections, 1);
        assert.equal(signs(), 0);
        assert.ok(before.equals(await fs.readFile(options.paths.state)));
        for (const side of [buyer, seller]) {
          assert.equal(side.snapshot().reservedAtomic, '400');
          assert.equal(side.snapshot().cumulativeAtomic, '0');
        }
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    },
  );

void test('R04 a truncated buyer journal with two live reservations refuses both recovery owners', async (t) => {
  const { buyer, seller, options, signs, rig } = await openPair(t);
  await buyer.dispose();
  const state = options.paths.state;
  const broken = '{"version":';
  await writePrivateFile(state, broken, BATCH_SESSION_DEFAULTS.stateBytes);
  const attempts = await Promise.allSettled([
    createBatchBuyer(options),
    createBatchBuyer(options),
  ]);
  for (const result of attempts) {
    if (result.status === 'fulfilled') await result.value.dispose();
    assert.equal(result.status, 'rejected');
  }
  await assert.rejects(createBatchBuyer(options), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(signs(), 0);
  assert.equal((await fs.readFile(state, 'utf8')) === broken, true);
  assert.equal(seller.snapshot().reservedAtomic, '400');
  assert.deepEqual(rig.calls, ['deposit']);
});

void test(
  'R04 a failed telemetry sink does not change overlapping responses or signed settlement',
  { timeout: 20000 },
  async (t) => {
    let failed = 0;
    const f = await blockProduct({
      maxInFlight: 2,
      telemetry: {
        engineKind: () => ENGINE_KINDS.OLLAMA,
        sink: {
          emit() {
            failed++;
            throw new Error('Synthetic telemetry outage');
          },
          async flush() {},
          async close() {
            return { emitted: 0, dropped: failed, failed: true };
          },
        },
      },
    });
    t.after(f.close);
    const held = batchDeferred<void>();
    const release = batchDeferred<void>();
    const first = f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
      t.signal,
      async () => {
        held.resolve();
        await release.promise;
      },
    );
    try {
      await Promise.race([held.promise, first]);
      const second = await f.buyer.execute(
        await f.offers.quote(2),
        f.offers.input,
        t.signal,
      );
      assert.equal(second.text, BLOCK_TEXT);
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '112');
      assert.ok(BigInt(f.f.buyer.snapshot().reservedAtomic) > 0n);
    } finally {
      release.resolve();
      const reply = await first;
      assert.equal(reply.text, BLOCK_TEXT);
    }
    assert.ok(failed > 0);
    assert.equal(f.offers.generations(), 2);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    const settled = await f.buyer.close();
    assert.equal(settled.chargedAtomic, '160');
    assert.equal(settled.refundedAtomic, '840');
    assert.deepEqual(f.f.calls, ['deposit', 'refund']);
  },
);

async function interruptedPublication(
  t: TestContext,
  state: string,
  publish: () => Promise<unknown>,
  retry: () => Promise<unknown>,
  signs: () => number,
) {
  let writes = 0;
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === state && ++writes === 2)
      throw Object.assign(new Error('Synthetic disk exhaustion'), {
        code: 'ENOSPC',
      });
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(publish(), {
      code: SESSION_CODES.UNAVAILABLE,
    });
    assert.equal(writes, 2);
    assert.equal(signs(), 1);
    await assert.rejects(retry(), {
      code: SESSION_CODES.UNAVAILABLE,
    });
    assert.equal(signs(), 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

void test('R04 a lost signature publication poisons repeated attempts before a second signer call', async (t) => {
  const { buyer, seller, options, signs, a } = await openPair(t);
  const publish = () => buyer.approveBlock(a, '30');
  await interruptedPublication(t, options.paths.state, publish, publish, signs);
  assert.equal(seller.snapshot().reservedAtomic, '400');
  assert.equal(seller.snapshot().cumulativeAtomic, '0');
});

void test('R04 whole-request recovery cannot sign again after a failed voucher write', async (t) => {
  const { rig, options, signs } = await tracked(t);
  const buyer = await createBatchBuyer(options);
  t.after(() => buyer.dispose());
  const request = rig.request(1);
  await buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '30');
  await interruptedPublication(
    t,
    options.paths.state,
    () => buyer.approve(bill, '30'),
    () => buyer.recoverApproval(),
    signs,
  );
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '0');
});
