import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createFreeBuyerReceipt,
  createFreeSellerReceipt,
  createPaidBuyerReceipt,
  createPaidSellerReceipt,
  type PaidReceiptPayment,
} from '@gyblos/core/receipts';
import { openReceiptStore } from '@gyblos/node/receipts';
import {
  CONTROL_CODES,
  P2P_ROLES,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_METHODS,
} from '@gyblos/protocol/constants';
import { verifyReceipt } from '@gyblos/protocol/receipt';
import {
  parseReceiptChannelRequest,
  parseReceiptChannelResponse,
} from '@gyblos/protocol/receipt-channel';
import {
  signSellerReceiptV2,
  verifyReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import { createReceiptService } from '@gyblos/transport-iroh/receipt-service';

import {
  buyerRecord,
  receiptSigner,
  sellerRecord,
} from './support/receipt-fixture';
import { paidPair } from './support/receipt-upload';
import {
  paidBuyerRecord,
  paidReceiptFixture,
  paidRecord,
  receiptAddress,
} from './support/receipt-v2';

void test('a v2 seller receipt and its countersignature cross the receipt channel unchanged', async () => {
  const { seller, buyer, receipt } = await paidPair();
  let confirmed: unknown;
  const service = createReceiptService({
    nodeId: seller.nodeId,
    store: {
      async load() {
        return { seller: receipt.seller };
      },
      async confirm(value) {
        confirmed = value;
        return true;
      },
    },
  });
  const signal = new AbortController().signal;
  const get = parseReceiptChannelRequest({
    version: RECEIPT_CHANNEL.version,
    requestId: 'aa'.repeat(16),
    method: RECEIPT_CHANNEL_METHODS.GET,
    params: {
      executionRequestId: receipt.seller.record.requestId,
      requestDigest: receipt.seller.record.requestDigest,
    },
  });
  const found = await service.respond(get, buyer.nodeId, signal);
  assert.deepEqual(parseReceiptChannelResponse(found), found);
  if (!('result' in found) || !found.result) assert.fail();
  assert.deepEqual(await verifyReceiptV2(found.result.receipt), {
    seller: receipt.seller,
  });
  const confirm = parseReceiptChannelRequest({
    version: RECEIPT_CHANNEL.version,
    requestId: 'bb'.repeat(16),
    method: RECEIPT_CHANNEL_METHODS.CONFIRM,
    params: { receipt },
  });
  const paired = await service.respond(confirm, buyer.nodeId, signal);
  assert.deepEqual(parseReceiptChannelResponse(paired), paired);
  assert.deepEqual(await verifyReceiptV2(confirmed), receipt);
});

void test('both private stores keep a bounded v2 receipt for their own role', async () => {
  const { seller, buyer, receipt } = await paidPair();
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-receipts-v2-'),
  );
  try {
    const key = {
      executionRequestId: receipt.seller.record.requestId,
      requestDigest: receipt.seller.record.requestDigest,
      sellerNodeId: seller.nodeId,
      buyerNodeId: buyer.nodeId,
    };
    for (const role of [P2P_ROLES.SELLER, P2P_ROLES.BUYER] as const) {
      const store = openReceiptStore({
        environment: { GYBLOS_HOME: root },
        role,
        nodeId: role === P2P_ROLES.SELLER ? seller.nodeId : buyer.nodeId,
        now: () => 1_700_000_000_000,
      });
      await store.put(receipt);
      assert.deepEqual(
        await store.load(key, new AbortController().signal),
        receipt,
      );
      assert.equal(store.currentUploadHealth?.()?.pendingEntries, 1);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('a buyer refuses to countersign a seller channel that differs from its payment session', async () => {
  const f = paidReceiptFixture();
  const record = f.record;
  const seller = await signSellerReceiptV2(
    {
      ...record,
      channel: { ...record.channel, payer: receiptAddress(7) },
    },
    f.seller.sign,
  );
  const payment: PaidReceiptPayment = {
    pricing: record.pricing,
    amountAtomic: record.amountAtomic,
    feeAtomic: record.feeAtomic,
    channel: record.channel,
  };
  let signed = 0;
  await assert.rejects(
    createPaidBuyerReceipt(
      {
        seller,
        context: {
          requestId: record.requestId,
          requestDigest: record.requestDigest,
          sellerNodeId: record.sellerNodeId,
          buyerNodeId: record.buyerNodeId,
          owner: record.owner,
          selection: record.selection,
          reasoning: record.reasoning,
          streaming: record.streaming,
        },
        observed: paidBuyerRecord(record, record.requestDigest).observed,
        payment,
        metering: record.metering,
      },
      async (bytes) => {
        signed++;
        return f.buyer.sign(bytes);
      },
    ),
    { code: CONTROL_CODES.POLICY },
  );
  assert.equal(signed, 0);
});

void test('free receipts stay v1 and the free buyer refuses a paid v2 seller half', async () => {
  const seller = receiptSigner();
  const buyer = receiptSigner();
  const base = sellerRecord(seller.nodeId, buyer.nodeId);
  const input = {
    requestId: base.requestId,
    requestDigest: base.requestDigest,
    sellerNodeId: base.sellerNodeId,
    buyerNodeId: base.buyerNodeId,
    owner: base.owner,
    selection: base.selection,
    reasoning: base.reasoning,
    streaming: base.streaming,
    engineKind: base.engineKind,
    metering: base.metering,
    usage: base.usage,
    sizes: base.sizes,
    timing: base.timing,
    outcome: base.outcome,
    code: base.code,
    reason: base.reason,
    finishReason: base.finishReason,
  };
  const free = await createFreeSellerReceipt(input, seller.sign);
  assert.equal(free.seller.record.version, 1);
  assert.deepEqual(await verifyReceipt(free), free);
  const paidRecordInput = paidRecord(seller.nodeId, buyer.nodeId);
  const paid = await createPaidSellerReceipt(
    {
      record: input,
      payment: {
        pricing: {
          ...paidRecordInput.pricing,
          prices: {
            inputAtomicPerMtok: '1000000',
            outputAtomicPerMtok: '1000000',
          },
        },
        amountAtomic: '12',
        feeAtomic: '1',
        channel: {
          ...paidRecordInput.channel,
          baseAtomic: '0',
          cumulativeAtomic: '12',
          protocolFeeBps: 1000,
        },
      },
    },
    seller.sign,
  );
  assert.equal(paid.seller.record.version, 2);
  assert.deepEqual(await verifyReceiptV2(paid), paid);
  await assert.rejects(
    createFreeBuyerReceipt(
      {
        seller: paid.seller,
        context: {
          requestId: input.requestId,
          requestDigest: input.requestDigest,
          sellerNodeId: input.sellerNodeId,
          buyerNodeId: input.buyerNodeId,
          owner: input.owner,
          selection: input.selection,
          reasoning: input.reasoning,
          streaming: input.streaming,
        },
        observed: buyerRecord(base, base.requestDigest).observed,
      },
      buyer.sign,
    ),
    { code: CONTROL_CODES.POLICY },
  );
});
