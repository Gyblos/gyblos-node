import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PUBLIC_RECEIPT_STATUSES } from '@gyblos/core/constants';
import { classifyPublicReceipt } from '@gyblos/core/public-receipts';
import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';
import { RECEIPT_UPLOADER_OUTCOMES } from '@gyblos/node/constants';
import { createReceiptUploader } from '@gyblos/node/receipt-uploader';
import { openReceiptStore } from '@gyblos/node/receipts';
import {
  P2P_ROLES,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_METHODS,
} from '@gyblos/protocol/constants';
import {
  parseReceiptChannelRequest,
  parseReceiptChannelResponse,
} from '@gyblos/protocol/receipt-channel';
import {
  RECEIPT_UPLOAD,
  RECEIPT_UPLOAD_ARCHES,
  RECEIPT_UPLOAD_CLIENTS,
  RECEIPT_UPLOAD_PLATFORMS,
} from '@gyblos/protocol/receipt-upload';
import {
  RECEIPT_V3,
  sellerReceiptDigestV3,
  signBuyerReceiptV3,
  signSellerReceiptV3,
  splitReceiptAmounts,
  verifyReceiptV3,
  type ReceiptV3,
  type SellerReceiptV3,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

import { nativeFreeReceiptFixture } from './support/free-receipts';
import {
  COLLECTOR_ORIGIN,
  DEVNET_CHAIN,
  testCollector,
} from './support/metrics-collector';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { T0 } from './support/receipt-upload';
import { receiptUploadFixture } from './support/receipt-upload-fixture';
import {
  paidBuyerRecord,
  paidRecord,
  receiptAddress,
} from './support/receipt-v2';

type Fixture = Awaited<ReturnType<typeof receiptUploadFixture>>;

async function separated(f: Fixture, count = 2, index = 1): Promise<ReceiptV3> {
  const record = paidRecord(f.seller.nodeId, f.buyer.nodeId);
  const channel = {
    ...record.channel,
    cumulativeAtomic: String(count * 2 + 1),
    gaps: Array.from({ length: count }, (_, i): [string, string] => [
      String(i * 2 + 1),
      String(i * 2 + 2),
    ]),
  };
  const full: SellerReceiptV3 = {
    ...record,
    version: RECEIPT_V3.version,
    requestId: index.toString(16).padStart(32, '0'),
    channel,
    ...splitReceiptAmounts(channel),
    usage: { ...record.usage, outputTokens: count - 1 },
    pricing: {
      ...record.pricing,
      network: DEVNET_CHAIN.caip2,
      asset: DEVNET_CHAIN.usdc,
      prices: { inputAtomicPerMtok: '1000000', outputAtomicPerMtok: '1000000' },
    },
  };
  const seller = await signSellerReceiptV3(full, f.seller.sign);
  const confirmation = paidBuyerRecord(
    record,
    await sellerReceiptDigestV3(full),
  );
  const buyer = await signBuyerReceiptV3(
    {
      ...confirmation,
      version: RECEIPT_V3.version,
      requestId: full.requestId,
      observed: { ...confirmation.observed, outputTokens: count - 1 },
    },
    f.buyer.sign,
  );
  return { seller, buyer };
}

function uploader(f: Fixture, fetcher: typeof fetch) {
  const store = openReceiptStore({
    ...f.options,
    maxEntries: 256,
    maxBytes: 1048576,
    retentionMs: 604800000,
  });
  const sender = createReceiptUploader({
    store,
    nodeId: f.seller.nodeId,
    role: P2P_ROLES.SELLER,
    client: {
      kind: RECEIPT_UPLOAD_CLIENTS.SELLER_NODE,
      appVersion: 'test',
      platform: RECEIPT_UPLOAD_PLATFORMS.LINUX,
      arch: RECEIPT_UPLOAD_ARCHES.X64,
    },
    signer: f.seller.sign,
    url: COLLECTOR_ORIGIN + '/v1',
    fetch: fetcher,
    now: () => T0,
  });
  return { store, send: sender.uploadOnce };
}

void test('an incompatible collector leaves split receipts pending without blocking the next legacy page', async (t) => {
  const f = await receiptUploadFixture();
  t.after(f.close);
  const db = createCollectorD1();
  t.after(() => db.raw.close());
  const { app } = testCollector(createD1Storage(db));
  const calls: string[] = [];
  let upgraded = false;
  const { store, send } = uploader(f, async (input, init) => {
    calls.push(String(init?.method));
    if (init?.method === 'HEAD' && !upgraded)
      return new Response(null, { status: 200 });
    return app.request(String(input), init);
  });
  for (let i = 0; i < RECEIPT_UPLOAD.maxItems; i++)
    await store.put(await separated(f, 2, i + 1));
  f.advance(1);
  await store.put(f.envelope);
  assert.deepEqual(await send(), {
    outcome: RECEIPT_UPLOADER_OUTCOMES.UPLOADED,
    uploaded: 1,
  });
  assert.deepEqual(calls, ['HEAD', 'POST']);
  assert.equal((await store.listPending()).length, 50);
  assert.equal(
    db.rows('select version from collector_receipts')[0]?.version,
    1,
  );
  upgraded = true;
  for (let i = 0; i < 3 && (await store.listPending()).length; i++)
    await send();
  assert.equal((await store.listPending()).length, 0);
  assert.equal(
    db.rows('select version from collector_receipts where version=3').length,
    50,
  );
});

void test('the upgraded collector stores a split pair once after a seller-only report and replays', async (t) => {
  const f = await receiptUploadFixture();
  t.after(f.close);
  const db = createCollectorD1();
  t.after(() => db.raw.close());
  const storage = createD1Storage(db);
  const { app } = testCollector(storage);
  const { store, send } = uploader(f, async (input, init) =>
    app.request(String(input), init),
  );
  const pair = await separated(f, 20);
  const entry = await classifyPublicReceipt(pair);
  await store.put({ seller: pair.seller });
  assert.equal((await send()).uploaded, 1);
  assert.equal(
    (await storage.readEntries([entry.key])).get(entry.key)?.status,
    PUBLIC_RECEIPT_STATUSES.SELLER_ONLY,
  );
  await store.put(pair);
  assert.equal((await send()).uploaded, 1);
  assert.equal((await send()).uploaded, 0);
  assert.deepEqual(
    (await storage.readEntries([entry.key])).get(entry.key)?.receipt,
    pair,
  );
  assert.equal(db.rows('select * from collector_receipts').length, 1);
  const { channelId, payer } = pair.seller.record.channel;
  db.raw
    .prepare(
      `INSERT INTO collector_chain_channels (channel, payer, payee, mint, gyblos, deposit_atomic,
       last_signature, last_slot, updated_at)
     VALUES (?, ?, ?, ?, 1, '41', '', 0, ?)`,
    )
    .run(channelId, payer, receiptAddress(6), DEVNET_CHAIN.usdc, T0);
  await runAggregation(db, T0, DEVNET_CHAIN);
  await runAggregation(db, T0, DEVNET_CHAIN);
  assert.deepEqual(
    db
      .rows(
        'select bilateral, amount_atomic, fee_atomic from collector_agg_network_daily where paid=1',
      )
      .map((row) => ({ ...row })),
    [{ bilateral: 1, amount_atomic: 21, fee_atomic: 1 }],
  );
});

void test('a full split record fits both RPC frames and retains enough journal space to confirm after restart', async (t) => {
  const f = await receiptUploadFixture();
  t.after(f.close);
  const pair = await separated(f, RECEIPT_V3.maxGaps);
  const requestId = 'aa'.repeat(16);
  const confirm = {
    version: RECEIPT_CHANNEL.version,
    requestId,
    method: RECEIPT_CHANNEL_METHODS.CONFIRM,
    params: { receipt: pair },
  };
  const reply = {
    version: RECEIPT_CHANNEL.version,
    requestId,
    result: { receipt: pair },
  };
  assert.deepEqual(parseReceiptChannelRequest(confirm), confirm);
  assert.deepEqual(parseReceiptChannelResponse(reply), reply);
  for (const role of [P2P_ROLES.SELLER, P2P_ROLES.BUYER]) {
    const options = {
      ...f.options,
      role,
      nodeId: role === P2P_ROLES.SELLER ? f.seller.nodeId : f.buyer.nodeId,
    };
    const store = openReceiptStore(options);
    await store.put({ seller: pair.seller });
    const reserved = await store.uploadHealth();
    assert.ok(reserved.pendingBytes > 4096);
    await openReceiptStore(options).put(pair);
    const restored = openReceiptStore(options);
    assert.equal(
      (await restored.uploadHealth()).pendingBytes,
      reserved.pendingBytes,
    );
    assert.deepEqual((await restored.listPending())[0]?.receipt, pair);
  }
});

void test(
  'a native buyer negotiates v3 and both private stores retain the same signed split pair',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await nativeFreeReceiptFixture();
    t.after(f.close);
    const source = paidRecord(
      f.seller.id().toString(),
      f.buyer.id().toString(),
    );
    const {
      version: _version,
      pricing,
      amountAtomic,
      feeAtomic,
      channel,
      ...record
    } = source;
    const allocation: SplitReceiptChannel = {
      ...channel,
      cumulativeAtomic: '104',
      gaps: [['30', '64']],
    };
    const payment = { pricing, amountAtomic, feeAtomic, channel: allocation };
    f.sellerReceipts.paidPublisher.publish({ record, payment });
    await f.sellerReceipts.settled();
    const {
      requestId,
      requestDigest,
      sellerNodeId,
      buyerNodeId,
      owner,
      selection,
      reasoning,
      streaming,
    } = record;
    f.buyerReceipts.exchange(f.seller.addr(), {
      context: {
        requestId,
        requestDigest,
        sellerNodeId,
        buyerNodeId,
        owner,
        selection,
        reasoning,
        streaming,
      },
      observed: paidBuyerRecord(source, source.requestDigest).observed,
      payment,
      metering: record.metering,
    });
    await f.buyerReceipts.settled();
    assert.equal(f.buyerReceipts.health().saved, 1);
    const buyer = (await f.buyerStore.listPending())[0]?.receipt;
    const seller = (await f.sellerStore.listPending())[0]?.receipt;
    assert.ok(buyer?.buyer);
    assert.deepEqual(await verifyReceiptV3(buyer), seller);
  },
);
