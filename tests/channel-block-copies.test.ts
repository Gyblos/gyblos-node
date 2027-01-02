import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function windowRig(t: TestContext) {
  const f = await sessionRig({ maxInFlight: 2 });
  t.after(async () => {
    await f.dispose();
    await rm(f.root, { recursive: true });
  });
  return f;
}
async function activeWindow(f: Awaited<ReturnType<typeof windowRig>>) {
  const { buyer, terms, request } = f;
  const seller = f.seller();
  const peer = terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  for (const row of [request(1), request(2)]) {
    await buyer.beginBlocks(row);
    await seller.reserveBlocks(row, peer);
  }
  return { buyer, seller, request, peer };
}

void test('H64 the five block transitions leave siblings out of the mutable draft', async (t) => {
  const { buyer, seller, request, peer } = await activeWindow(
    await windowRig(t),
  );
  const intent = blockIntent(request(2), 0, '10', true);
  const expected = structuredClone(intent);
  const copies = t.mock.method(globalThis, 'structuredClone');
  await seller.checkpoint(intent);
  const voucher = await buyer.approveBlock(intent, '10');
  const signed = { ...voucher };
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  const full = copies.mock.calls.filter(
    ({ arguments: [source] }) =>
      typeof source === 'object' &&
      source !== null &&
      Object.hasOwn(source, 'requests') &&
      Object.hasOwn(source, 'blocks'),
  );
  intent.bill.chargedAtomic = '999';
  intent.usage.outputTokens = 999;
  voucher.signature = '';
  assert.deepEqual(await buyer.approveBlock(expected, '10'), signed);
  assert.deepEqual(
    buyer.acceptedBill?.(expected.bill.requestId),
    expected.bill,
  );
  assert.equal(buyer.snapshot().reservedAtomic, request(1).maxAtomic);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(full.length, 0, 'A checkpoint copied an unrelated reservation');
});

void test('H64 reused sibling rows survive a rejected checkpoint and can advance after an interleaved terminal', async (t) => {
  const { buyer, seller, request, peer } = await activeWindow(
    await windowRig(t),
  );
  async function accept(intent: ReturnType<typeof blockIntent>) {
    await seller.checkpoint(intent);
    const voucher = await buyer.approveBlock(intent, intent.bill.chargedAtomic);
    await seller.acceptBlock(intent, voucher, peer);
    await buyer.acknowledgeBlock(intent);
    assert.deepEqual(buyer.snapshot(), seller.snapshot());
    intent.bill.chargedAtomic = '999';
    intent.usage.outputTokens = 999;
    voucher.signature = '';
  }
  await accept(blockIntent(request(1), 0, '10'));
  const before = buyer.snapshot();
  const invalid = blockIntent(request(2), 0, '20', true, '9');
  await assert.rejects(seller.checkpoint(invalid), {
    code: SESSION_CODES.BINDING,
  });
  await assert.rejects(buyer.approveBlock(invalid, '20'), {
    code: SESSION_CODES.BINDING,
  });
  assert.deepEqual(buyer.snapshot(), before);
  assert.deepEqual(seller.snapshot(), before);
  await accept(blockIntent(request(2), 0, '20', true, '10'));
  await accept(blockIntent(request(1), 1, '40', true, '20'));
  assert.equal(buyer.snapshot().cumulativeAtomic, '60');
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(buyer.acceptedBill?.(request(2).requestId)?.chargedAtomic, '20');
});

void test('H64 replayed approvals cannot mutate a pending or accepted voucher', async (t) => {
  const { buyer, seller, request, peer } = await activeWindow(
    await windowRig(t),
  );
  const intent = blockIntent(request(1), 0, '10', true);
  await seller.checkpoint(intent);
  const voucher = await buyer.approveBlock(intent, '10');
  const signed = { ...voucher };
  voucher.signature = '';
  const pending = await buyer.approveBlock(intent, '10');
  assert.deepEqual(pending, signed);
  pending.maxClaimableAmount = '999';
  const recovered = await buyer.recoverBlockApproval();
  assert.deepEqual(recovered, { intent, voucher: signed });
  assert.ok(recovered);
  recovered.intent.usage.inputTokens++;
  recovered.intent.bill.chargedAtomic = '999';
  recovered.voucher.signature = '';
  await seller.acceptBlock(intent, signed, peer);
  await buyer.acknowledgeBlock(intent);
  const accepted = await buyer.approveBlock(intent, '10');
  assert.deepEqual(accepted, signed);
  accepted.signature = '';
  assert.deepEqual(await buyer.approveBlock(intent, '10'), signed);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
});

void test('H64 the seller verifier receives an isolated channel configuration', async (t) => {
  const f = await windowRig(t);
  const create = f.sellerOptions.facilitator;
  let verifications: number | undefined;
  f.sellerOptions.facilitator = async (...args) => {
    const service = await create(...args);
    return {
      ...service,
      async verify(payment, requirements) {
        if (verifications !== undefined && payment.payload.type === 'voucher') {
          const config = payment.payload.channelConfig;
          assert.ok(config && typeof config === 'object' && 'payer' in config);
          assert.equal(config.payer, f.terms.buyer);
          config.payer = '';
          verifications++;
        }
        return service.verify(payment, requirements);
      },
    };
  };
  await f.restart();
  const { buyer, seller, request, peer } = await activeWindow(f);
  const intent = blockIntent(request(1), 0, '10', true);
  await seller.checkpoint(intent);
  const voucher = await buyer.approveBlock(intent, '10');
  verifications = 0;
  await seller.acceptBlock(intent, voucher, peer);
  await seller.acceptBlock(intent, voucher, peer);
  await buyer.acknowledgeBlock(intent);
  assert.equal(verifications, 2);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
});
