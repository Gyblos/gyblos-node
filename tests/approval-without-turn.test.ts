import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';
import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { ControlAdmission } from '@gyblos/core/control-admission';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  type SessionBill,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';
import type { SessionApproval } from '@gyblos/protocol/session-blocks';
import {
  admitBatchTurn,
  createTurnlessApprovals,
} from '@gyblos/transport-iroh/batch-admission';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

import { blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { blockApproval, fullSeller } from './support/full-seller';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';
import { blockIntent } from './support/session-block-intent';

type Full = Awaited<ReturnType<typeof fullSeller>>;

async function delivered(
  { rig }: Pick<Full, 'rig'>,
  index: number,
  amount: string,
) {
  const request = rig.request(index);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, amount);
  return { bill, voucher: await rig.buyer.approve(bill, amount) };
}

async function forged({ channelId, maxClaimableAmount }: SessionVoucher) {
  const { signature } = await signBatchVoucher(await generateKeyPairSigner(), {
    channelId,
    maxClaimableAmount: BigInt(maxClaimableAmount),
    expiresAt: PAYMENT_SESSION.voucherExpiry,
  });
  return {
    channelId,
    maxClaimableAmount,
    expiresAt: PAYMENT_SESSION.voucherExpiry,
    signature,
  };
}

const busy = (error: unknown) =>
  error instanceof BatchClientError &&
  error.remote &&
  error.code === SESSION_CODES.BUSY;

void test(
  'a seller with every turn taken still collects an answer it delivered',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await fullSeller(t);
    const { bill, voucher } = await delivered(f, 1, '40');
    await f.fill();
    const reply = await f.approve(bill, voucher);
    assert.ok(reply.result && 'snapshot' in reply.result);
    assert.equal(reply.result.snapshot.cumulativeAtomic, '40');
    assert.equal(f.rig.seller().snapshot().cumulativeAtomic, '40');
    assert.equal(f.rig.seller().snapshot().reservedAtomic, '0');
  },
);

void test(
  'a seller with every turn taken still collects a part sent again on another connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await fullSeller(t);
    const request = f.rig.request(1);
    await f.rig.buyer.beginBlocks(request);
    await f.rig.seller().reserveBlocks(request, f.rig.terms.buyerNodeId);
    const intent = blockIntent(request, 0, '10');
    await f.rig.seller().checkpoint(intent);
    const voucher = await f.rig.buyer.approveBlock(intent, '10');
    await f.fill();
    const reads = f.chainReads();
    await assert.rejects(
      f.resume(blockApproval(intent, await forged(voucher))),
      busy,
    );
    await assert.rejects(f.resumeWindow(blockApproval(intent, voucher)), {
      code: SESSION_CODES.BINDING,
      remote: true,
    });
    assert.equal(f.chainReads(), reads);
    const ack = await f.resume(blockApproval(intent, voucher));
    assert.equal(ack.cumulativeAtomic, '10');
    assert.equal(f.rig.seller().snapshot().cumulativeAtomic, '10');
  },
);

void test(
  'many false approvals never read the chain and never keep out the real one',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await fullSeller(t, 6);
    const { bill, voucher } = await delivered(f, 1, '40');
    await f.fill();
    const reads = f.chainReads();
    const lies: [SessionBill, SessionVoucher][] = [
      [bill, voucher],
      [bill, await forged(voucher)],
      [{ ...bill, requestId: 'ab'.repeat(16) }, voucher],
    ];
    const refused = Promise.all(
      f.strangers.flatMap((approve, index) => {
        const [falseBill, falseVoucher] = lies[index % lies.length]!;
        return assert.rejects(approve(falseBill, falseVoucher), busy);
      }),
    );
    await assert.rejects(f.approve(bill, await forged(voucher)), busy);
    await refused;
    assert.equal(f.chainReads(), reads);
    assert.equal(f.rig.seller().snapshot().cumulativeAtomic, '0');
    const again = Promise.allSettled(
      f.strangers.map((approve) => approve(bill, voucher)),
    );
    assert.ok((await f.approve(bill, voucher)).result);
    await again;
    assert.equal(f.chainReads(), reads + 1);
    assert.equal(f.rig.seller().snapshot().cumulativeAtomic, '40');
  },
);

void test('a buyer cut before its second part was paid pays it while the seller is full', async (t) => {
  const limiter = createPeerLimiter();
  const queries = new ControlAdmission(() => performance.now());
  const collect = createTurnlessApprovals(1);
  const f = await blockProduct({
    enter: (signal) =>
      admitBatchTurn(
        {
          limiter,
          queries,
          peer: '12'.repeat(32),
          allowed: () => true,
          serve: () => () => {},
          collect,
        },
        signal,
      ),
  });
  t.after(f.close);
  const sign = f.f.buyer.approveBlock.bind(f.f.buyer);
  const signing = t.mock.method(
    f.f.buyer,
    'approveBlock',
    async (...args: Parameters<typeof sign>) => {
      const voucher = await sign(...args);
      if (args[0].index === 1) f.wire.reset();
      return voucher;
    },
  );
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
  );
  signing.mock.restore();
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '32');
  const turns = Array.from(
    { length: TRANSPORT_LIMITS.maxConcurrent },
    (_, turn) => limiter.enterQuery(`holder ${turn}`),
  );
  await assert.rejects(f.buyer.recoverApproval(), { code: SESSION_CODES.BUSY });
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '56');
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '56');
  assert.deepEqual(f.f.calls, ['deposit']);
  for (const release of turns) release!();
  assert.equal(await f.buyer.recoverApproval(), true);
  assert.equal((await f.buyer.reconcile())?.chargedAtomic, '56');
  assert.equal(f.offers.generations(), 1);
  assert.deepEqual(f.f.calls, ['deposit', 'refund']);
});

void test('only the exact signature that a delivered answer waits for is recognized', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const { bill, voucher } = await delivered({ rig }, 1, '40');
  const { buyerNodeId } = rig.terms;
  const awaits = (
    approval: SessionApproval,
    peer = buyerNodeId,
  ): Promise<boolean> | undefined =>
    rig.seller().awaitsApproval?.(approval, peer);
  const other = await generateKeyPairSigner();
  const lies: [string, SessionApproval, string?][] = [
    ['another peer', { bill, voucher }, 'ff'.repeat(32)],
    ['a signature of another key', { bill, voucher: await forged(voucher) }],
    [
      'another channel',
      { bill, voucher: { ...voucher, channelId: other.address } },
    ],
    [
      'another total',
      { bill, voucher: { ...voucher, maxClaimableAmount: '41' } },
    ],
    [
      'a bill that the seller never made',
      {
        bill: { ...bill, chargedAtomic: '1', cumulativeAtomic: '1' },
        voucher,
      },
    ],
    [
      'an unknown question',
      { bill: { ...bill, requestId: 'ab'.repeat(16) }, voucher },
    ],
    ['a malformed signature', { bill, voucher: { ...voucher, signature: '' } }],
    [
      'a whole answer presented as a part',
      blockApproval(blockIntent(bill, 0, '40'), voucher),
    ],
  ];
  for (const [name, approval, peer] of lies)
    assert.equal(await awaits(approval, peer), false, name);
  assert.equal(await awaits({ bill, voucher }), true);
  await rig.seller().accept(bill, voucher, buyerNodeId);
  await rig.buyer.acknowledge(bill.requestId);
  assert.equal(await awaits({ bill, voucher }), false);
  const pending = await delivered({ rig }, 2, '10');
  assert.equal(await awaits(pending), true);
  rig.time(rig.terms.expiresAt);
  assert.equal(await awaits(pending), false);
});

void test(
  'a full seller collects a bounded number of answers at once, one for each buyer',
  { timeout: 10_000 },
  async () => {
    const collect = createTurnlessApprovals(2);
    const held = batchDeferred<string>();
    let started = 0;
    const accept = () => {
      started++;
      return held.promise;
    };
    const known = async () => true;
    const refused = (peer: string, awaited: Parameters<typeof collect>[1]) =>
      assert.rejects(collect(peer, awaited, accept), {
        code: SESSION_CODES.BUSY,
      });
    const running = [collect('a', known, accept)];
    await until(() => started === 1);
    await refused('a', known);
    await refused('b', async () => false);
    await refused('b', () => undefined);
    running.push(collect('b', known, accept));
    await until(() => started === 2);
    await refused('c', known);
    assert.equal(started, 2);
    held.resolve('paid');
    assert.deepEqual(await Promise.all(running), ['paid', 'paid']);
    assert.equal(await collect('c', known, accept), 'paid');
  },
);
