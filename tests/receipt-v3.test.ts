import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  classifyPublicReceipt,
  mergePublicReceipt,
} from '@gyblos/core/public-receipts';
import {
  createPaidBuyerReceipt,
  createPaidSellerReceipt,
} from '@gyblos/core/receipts';
import {
  CONTROL_CODES,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_CHANNEL_METHODS,
} from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';
import {
  sellerReceiptDigestByVersion,
  verifyReceiptByVersion,
} from '@gyblos/protocol/receipt';
import {
  parseReceiptChannelRequest,
  parseReceiptChannelResponse,
} from '@gyblos/protocol/receipt-channel';
import { verifyReceiptV2 } from '@gyblos/protocol/receipt-v2';
import { verifyReceiptV3 } from '@gyblos/protocol/receipt-v3';
import { signingBytes } from '@gyblos/protocol/signing';
import { createReceiptService } from '@gyblos/transport-iroh/receipt-service';

import { paidBuyerRecord, paidReceiptFixture } from './support/receipt-v2';

async function vector() {
  const raw: unknown = JSON.parse(
    await readFile(
      new URL('../packages/protocol/vectors/receipt-v3.json', import.meta.url),
      'utf8',
    ),
  );
  return controlObject(raw, [
    'description',
    'sellerDomain',
    'buyerDomain',
    'sellerSigningHex',
    'buyerSigningHex',
    'sellerDigest',
    'receipt',
  ]);
}

void test('v3 split receipt bytes and paired signatures verify without changing v2', async () => {
  const data = await vector();
  const receipt = await verifyReceiptByVersion(data.receipt);
  assert.deepEqual(receipt, data.receipt);
  assert.ok(receipt.buyer);
  assert.equal(data.sellerDomain, 'gyblos/receipt-seller/v3\n');
  assert.equal(data.buyerDomain, 'gyblos/receipt-buyer/v3\n');
  assert.equal(
    await sellerReceiptDigestByVersion(receipt.seller.record),
    data.sellerDigest,
  );
  for (const [half, key, domain, hex] of [
    [
      receipt.seller,
      receipt.seller.record.sellerNodeId,
      data.sellerDomain,
      data.sellerSigningHex,
    ],
    [
      receipt.buyer,
      receipt.buyer.record.buyerNodeId,
      data.buyerDomain,
      data.buyerSigningHex,
    ],
  ] as const) {
    assert.ok(typeof domain === 'string' && typeof hex === 'string');
    const bytes = Buffer.from(hex, 'hex');
    assert.deepEqual(Buffer.from(signingBytes(domain, half.record)), bytes);
    assert.ok(
      verify(
        null,
        bytes,
        createPublicKey({
          format: 'jwk',
          key: {
            kty: 'OKP',
            crv: 'Ed25519',
            x: Buffer.from(key, 'hex').toString('base64url'),
          },
        }),
        Buffer.from(half.signature, 'hex'),
      ),
    );
  }
  assert.ok(typeof data.sellerSigningHex === 'string');
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(data.sellerSigningHex, 'hex'))
      .digest('hex'),
    data.sellerDigest,
  );
  await assert.rejects(verifyReceiptV2(receipt), {
    code: CONTROL_CODES.VERSION,
  });
});

void test('split receipt collector upgrades one seller record and keeps one item across retries', async () => {
  const { receipt } = await vector();
  const full = await classifyPublicReceipt(receipt);
  const half = await classifyPublicReceipt({ seller: full.receipt.seller });
  const merged = mergePublicReceipt(half, full);
  assert.equal(merged.entry, full);
  assert.equal(mergePublicReceipt(full, half).entry, full);
  assert.equal(mergePublicReceipt(full, full).entry, full);
  assert.equal(full.receipt.seller.record.amountAtomic, '90');
  assert.equal(full.receipt.seller.record.feeAtomic, '3');
});

void test('a split receipt response requires an explicit capable buyer and preserves exact replay', async () => {
  const data = await vector();
  const receipt = await verifyReceiptV3(data.receipt);
  const record = receipt.seller.record;
  const signal = new AbortController().signal;
  let confirmations = 0;
  const service = createReceiptService({
    nodeId: record.sellerNodeId,
    store: {
      async load(key) {
        assert.deepEqual(Object.keys(key).sort(), [
          'buyerNodeId',
          'executionRequestId',
          'requestDigest',
          'sellerNodeId',
        ]);
        return confirmations ? receipt : { seller: receipt.seller };
      },
      async confirm(pair) {
        assert.deepEqual(pair, receipt);
        confirmations++;
        return true;
      },
    },
  });
  const get = {
    version: RECEIPT_CHANNEL.version,
    requestId: 'dd'.repeat(16),
    method: RECEIPT_CHANNEL_METHODS.GET,
    params: {
      executionRequestId: record.requestId,
      requestDigest: record.requestDigest,
    },
  };
  const legacy = await service.respond(get, record.buyerNodeId, signal);
  assert.equal(legacy.error?.code, RECEIPT_CHANNEL_CODES.VERSION);
  const split = parseReceiptChannelRequest({
    ...get,
    params: { ...get.params, acceptVersion: 3 },
  });
  const first = parseReceiptChannelResponse(
    await service.respond(split, record.buyerNodeId, signal),
  );
  assert.deepEqual(first.result?.receipt, { seller: receipt.seller });
  const confirm = {
    ...get,
    method: RECEIPT_CHANNEL_METHODS.CONFIRM,
    params: { receipt },
  };
  for (let i = 0; i < 2; i++) {
    const response = parseReceiptChannelResponse(
      await service.respond(confirm, record.buyerNodeId, signal),
    );
    assert.deepEqual(response.result?.receipt, receipt);
  }
  assert.equal(confirmations, 1);
});

void test('buyer signs only its own accepted split even when another allocation has identical charge and fee', async () => {
  const { seller, buyer, record } = paidReceiptFixture();
  const {
    version: _version,
    pricing,
    amountAtomic,
    feeAtomic: _fee,
    channel,
    ...evidence
  } = record;
  const payment = {
    pricing,
    amountAtomic,
    feeAtomic: '2',
    channel: { ...channel, cumulativeAtomic: '104', gaps: [['30', '64']] },
  };
  const signed = await createPaidSellerReceipt(
    { record: evidence, payment },
    seller.sign,
  );
  const context = {
    requestId: record.requestId,
    requestDigest: record.requestDigest,
    sellerNodeId: record.sellerNodeId,
    buyerNodeId: record.buyerNodeId,
    owner: record.owner,
    selection: record.selection,
    reasoning: record.reasoning,
    streaming: record.streaming,
  };
  const input = {
    seller: signed.seller,
    context,
    observed: paidBuyerRecord(record, record.requestDigest).observed,
    metering: record.metering,
    payment,
  };
  let signs = 0;
  const signer = async (bytes: Uint8Array) => {
    signs++;
    return buyer.sign(bytes);
  };
  const different = {
    ...payment,
    channel: { ...payment.channel, gaps: [['29', '63']] },
  };
  await assert.rejects(
    createPaidBuyerReceipt({ ...input, payment: different }, signer),
    { code: CONTROL_CODES.POLICY },
  );
  assert.equal(signs, 0);
  const pending = createPaidBuyerReceipt(input, signer);
  payment.channel.gaps[0]![0] = '19';
  const pair = await pending;
  assert.deepEqual(await verifyReceiptByVersion(pair), pair);
  assert.equal(signs, 1);
});
