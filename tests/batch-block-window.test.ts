import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  acceptedKeyCharge,
  acceptedRequestCharge,
  createBatchBuyer,
  createBatchSeller,
  finalizedKeyCharge,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function setup(t: TestContext, charges?: string[]) {
  const rig = await sessionRig();
  await rig.dispose();
  const buyer = await createBatchBuyer({ ...rig.buyerOptions, maxInFlight: 2 });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    facilitator: async (...args) => {
      const service = await rig.sellerOptions.facilitator(...args);
      return {
        ...service,
        verify: async (payload, requirements) => {
          if (payload.payload.type === 'voucher' && charges) {
            assert.equal(payload.accepted.amount, requirements.amount);
            charges.push(requirements.amount);
          }
          return service.verify(payload, requirements);
        },
      };
    },
    maxInFlight: 2,
  });
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  const peer = rig.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const a = rig.request(1, '600');
  const b = rig.request(2, '400');
  for (const row of [a, b]) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  async function accept(intent: SessionBlockIntent) {
    await seller.checkpoint(intent);
    const voucher = await buyer.approveBlock(intent, intent.bill.chargedAtomic);
    await seller.acceptBlock(intent, voucher, peer);
    await buyer.acknowledgeBlock(intent);
    assert.deepEqual(seller.snapshot(), buyer.snapshot());
    return voucher;
  }
  return { buyer, seller, peer, a, b, accept, rig };
}
void test('interleaved signed prefixes add only their own deltas and reject stale totals', async (t) => {
  const { buyer, seller, a, b, accept, rig } = await setup(t);
  await accept(blockIntent(a, 0, '20'));
  await assert.rejects(seller.checkpoint(blockIntent(b, 0, '30', true)), {
    code: SESSION_CODES.BINDING,
  });
  await accept(blockIntent(b, 0, '30', true, '20'));
  assert.equal(buyer.snapshot().reservedAtomic, '580');
  await accept(blockIntent(a, 1, '60', true, '30'));
  assert.equal(buyer.snapshot().cumulativeAtomic, '90');
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  for (const [request, charge, total] of [
    [a, '60', '90'],
    [b, '30', '50'],
  ] as const) {
    const review = await acceptedRequestCharge(
      rig.buyerOptions.paths,
      {
        channelId: buyer.snapshot().channelId,
        sellerNodeId: rig.terms.sellerNodeId,
        requestId: request.requestId,
        baseAtomic: '0',
      },
      {
        version: BUYER_API.VERSION,
        policyId: '1'.repeat(32),
        model: 'synthetic',
        maxTokens: 10,
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        maxAtomic: '100000',
      },
    );
    assert.equal(review?.chargedAtomic, charge);
    assert.equal(review?.cumulativeAtomic, total);
  }
  assert.equal((await seller.close()).chargedAtomic, '90');
});
void test('unverified work never adds to either stream and only a single signature can await ACK', async (t) => {
  const { buyer, seller, peer, a, b, accept } = await setup(t);
  const intent = blockIntent(b, 0, '30', true);
  await seller.checkpoint(intent);
  await assert.rejects(buyer.approveBlock(intent, '29'), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(buyer.snapshot().cumulativeAtomic, '0');
  await assert.rejects(seller.checkpoint(blockIntent(a, 0, '10')), {
    code: SESSION_CODES.BUSY,
  });
  const voucher = await buyer.approveBlock(intent, '30');
  await assert.rejects(
    buyer.approveBlock(blockIntent(a, 0, '10', false, '30'), '10'),
    { code: SESSION_CODES.BUSY },
  );
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  await accept(blockIntent(a, 0, '10', true, '30'));
  assert.equal((await seller.close()).chargedAtomic, '40');
});
void test('stopping at an acknowledged prefix releases only that request and cannot sign a suffix', async (t) => {
  const { buyer, seller, a, b, accept, rig, peer } = await setup(t);
  const prefix = blockIntent(a, 0, '30');
  await accept(prefix);
  await accept(blockIntent(b, 0, '10', true, '30'));
  assert.ok(buyer.stopAtPrefix && seller.stopAtPrefix);
  await assert.rejects(
    buyer.stopAtPrefix({ ...prefix, digest: 'ab'.repeat(32) }),
    { code: SESSION_CODES.BINDING },
  );
  await seller.stopAtPrefix(prefix);
  await buyer.stopAtPrefix(prefix);
  await buyer.stopAtPrefix(prefix);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(seller.snapshot().reservedAtomic, '0');
  await assert.rejects(
    buyer.approveBlock(blockIntent(a, 1, '40', true, '10'), '40'),
    { code: SESSION_CODES.BINDING },
  );
  const c = rig.request(3, '960');
  await buyer.beginBlocks(c);
  await seller.reserveBlocks(c, peer);
  await accept(blockIntent(c, 0, '20', true, '40'));
  assert.equal((await seller.close()).chargedAtomic, '60');
});
void test('recovery selects only the signed outstanding intent even with an earlier live prefix', async (t) => {
  const { buyer, seller, peer, accept, a, b } = await setup(t);
  await accept(blockIntent(a, 0, '20'));
  const last = blockIntent(b, 0, '30', true, '20');
  await seller.checkpoint(last);
  const voucher = await buyer.approveBlock(last, '30');
  await seller.acceptBlock(last, voucher, peer);
  assert.equal(buyer.pendingBlockRequest()?.requestId, b.requestId);
  assert.deepEqual(await buyer.recoverBlockApproval(), {
    intent: last,
    voucher,
  });
  await buyer.acknowledgeBlock(last);
  assert.equal(await buyer.recoverBlockApproval(), undefined);
});

void test('an API key can account for its verified result while a sibling streams', async (t) => {
  const { a, b, accept, rig } = await setup(t);
  const { terms } = rig;
  await accept(blockIntent(a, 0, '20'));
  await accept(blockIntent(b, 0, '30', true, '20'));
  const result = await acceptedKeyCharge(
    rig.buyerOptions.paths,
    {
      ...b,
      sellerNodeId: terms.sellerNodeId,
      executionDigest: b.requestDigest,
    },
    { payer: terms.buyer, network: terms.network, mint: terms.mint },
    terms.buyerNodeId,
  );
  assert.equal(result?.approvedAtomic, '30');
});
void test('a partial aggregate settlement cannot be assigned to one interleaved API key', async (t) => {
  const { a, b, accept, rig, seller } = await setup(t);
  const { terms } = rig;
  await accept(blockIntent(a, 0, '20'));
  await accept(blockIntent(b, 0, '30', true, '20'));
  await accept(blockIntent(a, 1, '60', true, '30'));
  const settled = await seller.close();
  const charged = await finalizedKeyCharge(
    rig.buyerOptions.paths,
    {
      ...a,
      sellerNodeId: terms.sellerNodeId,
      executionDigest: a.requestDigest,
    },
    { payer: terms.buyer, network: terms.network, mint: terms.mint },
    terms.buyerNodeId,
    async () => ({
      ...settled,
      chargedAtomic: '50',
      refundedAtomic: '950',
      transaction: 'synthetic',
    }),
  );
  assert.equal(charged, undefined);
});

void test('reopening both journals retires only acknowledged prefixes while retaining the exact pending voucher', async (t) => {
  const { buyer, seller, a, b, accept, rig, peer } = await setup(t);
  await accept(blockIntent(a, 0, '20'));
  const next = blockIntent(b, 0, '30', false, '20');
  await seller.checkpoint(next);
  const voucher = await buyer.approveBlock(next, '30');
  await buyer.dispose();
  await seller.dispose();
  const client = await createBatchBuyer({
    ...rig.buyerOptions,
    maxInFlight: 2,
  });
  t.after(() => client.dispose());
  const host = await createBatchSeller({
    ...rig.sellerOptions,
    maxInFlight: 2,
  });
  t.after(() => host.dispose());
  assert.equal(client.acceptedBill?.(a.requestId)?.chargedAtomic, '20');
  assert.equal(host.snapshot().reservedAtomic, '400');
  assert.deepEqual(await client.recoverBlockApproval(), {
    intent: next,
    voucher,
  });
  await host.acceptBlock(next, voucher, peer);
  await client.acknowledgeBlock(next);
  assert.equal(client.snapshot().reservedAtomic, '0');
  assert.equal(host.snapshot().reservedAtomic, '0');
  assert.equal(client.snapshot().cumulativeAtomic, '50');
  const fresh = rig.request(3, '950');
  await client.beginBlocks(fresh);
  await host.reserveBlocks(fresh, peer);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('an idle restarted seller settles only signed usage with a second unsigned hold', async (t) => {
  const { buyer, seller, a, b, accept, rig } = await setup(t);
  await accept(blockIntent(a, 0, '20', true));
  const unsigned = blockIntent(b, 0, '30', false, '20');
  await seller.checkpoint(unsigned);
  let checks = 0;
  await assert.rejects(
    buyer.approveBlock(unsigned, '30', () => {
      if (++checks === 2) throw new Error('Stopped before signature');
    }),
    { code: SESSION_CODES.UNAVAILABLE },
  );
  assert.equal(checks, 2);
  await assert.rejects(seller.close(), { code: SESSION_CODES.BUSY });
  await seller.dispose();
  await buyer.dispose();
  const host = await createBatchSeller({
    ...rig.sellerOptions,
    maxInFlight: 2,
  });
  t.after(() => host.dispose());
  const client = await createBatchBuyer({
    ...rig.buyerOptions,
    maxInFlight: 2,
  });
  t.after(() => client.dispose());
  assert.equal(await client.recoverBlockApproval(), undefined);
  assert.equal(client.snapshot().reservedAtomic, '400');
  const settlement = await host.close();
  assert.equal(settlement.chargedAtomic, '20');
  assert.equal(settlement.refundedAtomic, '980');
  await client.reconcile(rig.sellerOptions.observe);
  assert.equal(client.snapshot().reservedAtomic, '0');
  assert.equal(client.snapshot().cumulativeAtomic, '20');
});

void test('F02 verification uses only each new increment after an earlier prefix settles', async (t) => {
  const charges: string[] = [];
  const { a, b, accept, seller, peer } = await setup(t, charges);
  charges.length = 0;
  await accept(blockIntent(b, 0, '80', true));
  await accept(blockIntent(a, 0, '40', false, '80'));
  const final = blockIntent(a, 1, '100', true, '80');
  const signed = await accept(final);
  await seller.acceptBlock(final, signed, peer);
  assert.deepEqual(charges, ['80', '40', '60', '0']);
  assert.equal(seller.snapshot().cumulativeAtomic, '180');
});

void test('F03 duplicate checkpoints, signatures and ACKs apply one charge and reject changed requests', async (t) => {
  const { buyer, seller, peer, a, b } = await setup(t);
  for (const repeat of [
    { ...a, requestDigest: 'bb'.repeat(32) },
    { ...a, maxAtomic: '100' },
  ]) {
    await assert.rejects(buyer.beginBlocks(repeat));
    await assert.rejects(seller.reserveBlocks(repeat, peer));
  }
  const intent = blockIntent(a, 0, '20');
  await seller.checkpoint(intent);
  await seller.checkpoint(intent);
  const first = await buyer.approveBlock(intent, '20');
  assert.deepEqual(await buyer.approveBlock(intent, '20'), first);
  for (let i = 0; i < 2; i++) {
    await seller.acceptBlock(intent, first, peer);
    await buyer.acknowledgeBlock(intent);
  }
  const changed = { ...intent, digest: 'dd'.repeat(32) };
  await assert.rejects(seller.checkpoint(changed));
  await assert.rejects(buyer.approveBlock(changed, '20'));
  await assert.rejects(buyer.acknowledgeBlock(changed));
  for (const side of [buyer, seller]) {
    assert.equal(side.snapshot().cumulativeAtomic, '20');
    assert.equal(side.snapshot().reservedAtomic, '980');
  }
  const next = blockIntent(b, 0, '30', true, '20');
  await seller.checkpoint(next);
  await seller.acceptBlock(next, await buyer.approveBlock(next, '30'), peer);
  await buyer.acknowledgeBlock(next);
  await buyer.acknowledgeBlock(intent);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(buyer.snapshot().cumulativeAtomic, '50');
});

void test('F04 stale channel evidence after renewal cannot consume an identical request in the new window', async (t) => {
  const old = await setup(t);
  const { a, b, rig, peer } = old;
  const intent = blockIntent(a, 0, '20', true);
  const stale = await old.accept(intent);
  await old.accept(blockIntent(b, 0, '30', true, '20'));
  const closed = await old.seller.close();
  await old.buyer.reconcile(rig.sellerOptions.observe);
  await old.buyer.dispose();
  await old.seller.dispose();
  const terms = { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 };
  for (const paths of [rig.buyerOptions.paths, rig.sellerOptions.paths]) {
    await renewBatchSession({
      paths,
      terms,
      expectedChannelId: closed.channelId,
      observe: rig.sellerOptions.observe,
      now: rig.now,
    });
  }
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    terms,
    maxInFlight: 2,
  });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    terms,
    maxInFlight: 2,
  });
  t.after(async () => {
    await buyer.dispose();
    await seller.dispose();
  });
  const opened = await seller.open(await buyer.open(undefined, true));
  assert.notEqual(opened.channelId, closed.channelId);
  for (const request of [a, b]) {
    await buyer.beginBlocks(request);
    await seller.reserveBlocks(request, peer);
  }
  await seller.checkpoint(intent);
  const fresh = await buyer.approveBlock(intent, '20');
  const before = seller.snapshot();
  await assert.rejects(seller.acceptBlock(intent, stale, peer), {
    code: SESSION_CODES.BINDING,
  });
  assert.deepEqual(seller.snapshot(), before);
  await seller.acceptBlock(intent, fresh, peer);
  await buyer.acknowledgeBlock(intent);
  const next = blockIntent(b, 0, '30', true, '20');
  await seller.checkpoint(next);
  await seller.acceptBlock(next, await buyer.approveBlock(next, '30'), peer);
  await buyer.acknowledgeBlock(next);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(seller.snapshot().reservedAtomic, '0');
  assert.equal((await seller.close()).chargedAtomic, '50');
});
