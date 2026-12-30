import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { classifyPublicReceipt } from '@gyblos/core/public-receipts';
import {
  buildFreeBuyerReceipt,
  buildPaidBuyerReceipt,
  buildPaidSellerReceipt,
  createFreeBuyerReceipt,
  createFreeSellerReceipt,
  createPaidBuyerReceipt,
  createPaidSellerReceipt,
} from '@gyblos/core/receipts';
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';
import { parseSellerReceipt, verifyReceipt } from '@gyblos/protocol/receipt';
import {
  parseSellerReceiptV2,
  sellerReceiptDigestV2,
  verifyReceiptV2,
} from '@gyblos/protocol/receipt-v2';

import {
  buyerRecord,
  receiptSigner,
  sellerRecord,
} from './support/receipt-fixture';

function cacheCase() {
  const seller = receiptSigner();
  const buyer = receiptSigner();
  const base = sellerRecord(seller.nodeId, buyer.nodeId);
  const context = {
    requestId: base.requestId,
    requestDigest: base.requestDigest,
    sellerNodeId: base.sellerNodeId,
    buyerNodeId: base.buyerNodeId,
    owner: base.owner,
    selection: base.selection,
    reasoning: base.reasoning,
    streaming: base.streaming,
  };
  const record = {
    ...context,
    engineKind: base.engineKind,
    metering: base.metering,
    usage: { ...base.usage, cachedInputTokens: 4 },
    sizes: base.sizes,
    timing: base.timing,
    outcome: base.outcome,
    code: base.code,
    reason: base.reason,
    finishReason: base.finishReason,
  };
  const payment = {
    pricing: {
      kind: OFFER_PRICING_KINDS.PAID,
      prices: {
        inputAtomicPerMtok: '1000000',
        outputAtomicPerMtok: '1000000',
        cachedInputAtomicPerMtok: '500000',
      },
      network: 'solana:synthetic',
      asset: base.owner,
    },
    amountAtomic: '10',
    feeAtomic: '0',
    channel: {
      channelId: '1'.repeat(31) + '2',
      payer: base.owner,
      baseAtomic: '0',
      cumulativeAtomic: '10',
      protocolFeeBps: 400,
    },
  };
  const evidence = {
    context,
    observed: buyerRecord(base, base.requestDigest).observed,
    payment,
    metering: base.metering,
    cachedInputTokens: 4,
  };
  return { buyer, seller, base, record, payment, evidence };
}

void test('paid receipt binds the discounted input subset and the buyer verifies it before signing', async () => {
  const { buyer, seller, record, payment, evidence } = cacheCase();
  const envelope = await createPaidSellerReceipt(
    { record, payment },
    seller.sign,
  );
  const input = { seller: envelope.seller, ...evidence };
  const pair = await createPaidBuyerReceipt(input, buyer.sign);
  assert.deepEqual((await classifyPublicReceipt(pair)).receipt, pair);
  assert.equal(pair.seller.record.usage.cachedInputTokens, 4);
  assert.equal(pair.seller.record.amountAtomic, '10');
  await assert.rejects(
    buildPaidBuyerReceipt({ ...input, cachedInputTokens: 5 }),
    { code: CONTROL_CODES.POLICY },
  );
  const pricing = {
    ...payment.pricing,
    prices: { ...payment.pricing.prices, cachedInputAtomicPerMtok: '499999' },
  };
  await assert.rejects(
    buildPaidBuyerReceipt({ ...input, payment: { ...payment, pricing } }),
    { code: CONTROL_CODES.POLICY },
  );
  const tampered = structuredClone(pair);
  tampered.seller.record.usage.cachedInputTokens = 5;
  await assert.rejects(verifyReceiptV2(tampered), {
    code: CONTROL_CODES.SIGNATURE,
  });
});

void test('cache-priced receipts refuse overcharging, undercharging and inconsistent cache evidence', () => {
  const { record, payment, base } = cacheCase();
  const signed = buildPaidSellerReceipt({ record, payment });
  for (const cachedInputTokens of [-1, 8, 0.5, undefined]) {
    assert.throws(() =>
      parseSellerReceiptV2({
        ...signed,
        usage: { ...signed.usage, cachedInputTokens },
      }),
    );
  }
  assert.throws(() =>
    parseSellerReceipt({ ...base, pricing: payment.pricing }),
  );
  const { cachedInputAtomicPerMtok: _unused, ...prices } =
    payment.pricing.prices;
  assert.throws(() =>
    parseSellerReceipt({
      ...base,
      pricing: { ...payment.pricing, prices },
      usage: record.usage,
    }),
  );
  for (const amountAtomic of ['9', '12']) {
    const changed = {
      ...payment,
      amountAtomic,
      channel: { ...payment.channel, cumulativeAtomic: amountAtomic },
    };
    assert.throws(() => buildPaidSellerReceipt({ record, payment: changed }), {
      code: CONTROL_CODES.POLICY,
    });
  }
  const declared = { ...record, metering: CONTROL_METERING_MODES.DECLARED };
  const above = {
    ...payment,
    amountAtomic: '12',
    channel: { ...payment.channel, cumulativeAtomic: '12' },
  };
  assert.throws(
    () => buildPaidSellerReceipt({ record: declared, payment: above }),
    { code: CONTROL_CODES.POLICY },
  );
  for (const usage of [base.usage, { ...base.usage, cachedInputTokens: 0 }]) {
    assert.deepEqual(
      buildPaidSellerReceipt({ record: { ...record, usage }, payment: above })
        .usage,
      usage,
    );
  }
});

void test('paid receipt/v2 cache vector has stable signed pricing and input evidence', async () => {
  const bytes = await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/receipt-cache-v2.json'),
    ),
    'utf8',
  );
  const data = controlObject(JSON.parse(bytes), [
    'description',
    'receipt',
    'sellerDigest',
  ]);
  const pair = await verifyReceiptV2(data.receipt);
  assert.deepEqual(pair, data.receipt);
  assert.equal(
    await sellerReceiptDigestV2(pair.seller.record),
    data.sellerDigest,
  );
  assert.equal(pair.seller.record.usage.cachedInputTokens, 1);
});

void test('paid receipts without a cache price preserve measured reads at the normal rate', async () => {
  const { buyer, seller, record, payment, evidence } = cacheCase();
  const ordinary = {
    ...payment,
    pricing: {
      ...payment.pricing,
      prices: { inputAtomicPerMtok: '1000000', outputAtomicPerMtok: '1000000' },
    },
    amountAtomic: '12',
    channel: { ...payment.channel, cumulativeAtomic: '12' },
  };
  const signed = await createPaidSellerReceipt(
    { record, payment: ordinary },
    seller.sign,
  );
  const input = { ...evidence, seller: signed.seller, payment: ordinary };
  const pair = await createPaidBuyerReceipt(input, buyer.sign);
  assert.equal(pair.seller.record.usage.cachedInputTokens, 4);
  assert.equal(pair.seller.record.amountAtomic, '12');
  assert.deepEqual((await classifyPublicReceipt(pair)).receipt, pair);
  await assert.rejects(
    buildPaidBuyerReceipt({ ...input, cachedInputTokens: 5 }),
    { code: CONTROL_CODES.POLICY },
  );
  const discounted = { ...payment, pricing: ordinary.pricing };
  assert.throws(() => buildPaidSellerReceipt({ record, payment: discounted }), {
    code: CONTROL_CODES.POLICY,
  });
});

void test('free receipts bind measured reads, preserve explicit zero and reject mismatches before countersigning', async () => {
  const { buyer, seller, record, evidence, base } = cacheCase();
  for (const cachedInputTokens of [0, 4, 7]) {
    const signed = await createFreeSellerReceipt(
      { ...record, usage: { ...record.usage, cachedInputTokens } },
      seller.sign,
    );
    const input = {
      seller: signed.seller,
      context: evidence.context,
      observed: { ...evidence.observed, inputTokens: null, outputTokens: null },
    };
    const pair = await createFreeBuyerReceipt(
      { ...input, cachedInputTokens },
      buyer.sign,
    );
    assert.equal(pair.seller.record.amountAtomic, '0');
    assert.equal(pair.seller.record.usage.cachedInputTokens, cachedInputTokens);
    assert.deepEqual((await classifyPublicReceipt(pair)).receipt, pair);
    await assert.rejects(buildFreeBuyerReceipt(input), {
      code: CONTROL_CODES.POLICY,
    });
    await assert.rejects(
      buildFreeBuyerReceipt({ ...input, cachedInputTokens: 5 }),
      { code: CONTROL_CODES.POLICY },
    );
    const changed = structuredClone(pair);
    changed.seller.record.usage.cachedInputTokens = 2;
    await assert.rejects(verifyReceipt(changed), {
      code: CONTROL_CODES.SIGNATURE,
    });
  }
  for (const cachedInputTokens of [-1, 8, 0.5, null, undefined]) {
    assert.throws(
      () =>
        parseSellerReceipt({
          ...base,
          usage: { ...base.usage, cachedInputTokens },
        }),
      { code: CONTROL_CODES.INVALID },
    );
  }
});

void test('free and paid signed cache measurements verify against independent vectors without a cache tariff', async () => {
  const bytes = await readFile(
    new URL(
      import.meta
        .resolve('@gyblos/protocol/vectors/receipt-measured-cache.json'),
    ),
    'utf8',
  );
  const data = controlObject(JSON.parse(bytes), [
    'description',
    'free',
    'paid',
  ]);
  const free = await verifyReceipt(data.free);
  const paid = await verifyReceiptV2(data.paid);
  assert.deepEqual(free, data.free);
  assert.deepEqual(paid, data.paid);
  assert.equal(free.seller.record.usage.cachedInputTokens, 0);
  assert.equal(paid.seller.record.usage.cachedInputTokens, 1);
  assert.equal(
    paid.seller.record.pricing.prices.cachedInputAtomicPerMtok,
    undefined,
  );
  assert.equal(paid.seller.record.amountAtomic, '70');
});
