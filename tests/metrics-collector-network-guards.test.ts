import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import {
  COLLECTOR_CHAINS,
  COLLECTOR_DB_BINDING,
  COLLECTOR_ERRORS,
  COLLECTOR_LIMITERS,
  COLLECTOR_NETWORK_BINDING,
  COLLECTOR_NETWORK_INVALID,
  COLLECTOR_ROUTES,
} from '@gyblos/metrics-collector/constants';
import { createMemoryStorage } from '@gyblos/metrics-collector/storage-memory';
import {
  scheduledAggregation,
  scheduledChainIndex,
} from '@gyblos/metrics-collector/worker';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import {
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
  type ReceiptV2,
  type SellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';

import {
  COLLECTOR_CLIENT_IP,
  COLLECTOR_ORIGIN,
  fakeLimiter,
  responseJson,
  signUpload,
  testCollector,
} from './support/metrics-collector';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { freePair, sellerUpload, T0 } from './support/receipt-upload';
import { paidBuyerRecord, paidReceiptFixture } from './support/receipt-v2';

const MAINNET = COLLECTOR_CHAINS[SOLANA_NETWORKS.MAINNET];
const DEVNET = COLLECTOR_CHAINS[SOLANA_NETWORKS.DEVNET];

async function paidUpload(network: string, asset: string) {
  const { seller, buyer, record } = paidReceiptFixture();
  const priced: SellerReceiptV2 = {
    ...record,
    pricing: {
      kind: OFFER_PRICING_KINDS.PAID,
      prices: { inputAtomicPerMtok: '7000000', outputAtomicPerMtok: '7000000' },
      network,
      asset,
    },
  };
  const receipt: ReceiptV2 = {
    seller: await signSellerReceiptV2(priced, seller.sign),
    buyer: await signBuyerReceiptV2(
      paidBuyerRecord(priced, await sellerReceiptDigestV2(priced)),
      buyer.sign,
    ),
  };
  return signUpload(sellerUpload(seller.nodeId, receipt), seller.sign);
}

void test("a collector refuses paid receipts priced on another network and keeps its own network's and free ones", async () => {
  for (const [chain, other] of [
    [MAINNET, DEVNET],
    [DEVNET, MAINNET],
  ] as const) {
    const memory = createMemoryStorage();
    const { post } = testCollector(memory.storage, { chain });
    for (const [network, asset] of [
      [other.caip2, other.usdc],
      [chain.caip2, other.usdc],
      [other.caip2, chain.usdc],
    ] as const)
      assert.deepEqual(
        await responseJson(await post(await paidUpload(network, asset))),
        { status: 400, body: { error: COLLECTOR_ERRORS.UPLOAD_POLICY } },
      );
    assert.equal(memory.entries.size, 0);
    assert.deepEqual(
      await responseJson(await post(await paidUpload(chain.caip2, chain.usdc))),
      { status: 200, body: { receivedAt: T0, accepted: 1 } },
    );
    const { seller, receipt } = await freePair();
    assert.equal(
      (
        await post(
          await signUpload(sellerUpload(seller.nodeId, receipt), seller.sign),
        )
      ).status,
      200,
    );
    assert.equal(memory.entries.size, 2);
  }
});

void test('a collector without a chain fails closed', async () => {
  const app = createMetricsCollector({
    storage: createMemoryStorage().storage,
    limiters: Object.fromEntries(
      Object.values(COLLECTOR_LIMITERS).map((name) => [name, fakeLimiter()]),
    ),
  });
  const response = await app.request(
    `${COLLECTOR_ORIGIN}${COLLECTOR_ROUTES.HEALTH}`,
    {
      headers: { 'cf-connecting-ip': COLLECTOR_CLIENT_IP },
    },
  );
  assert.equal(response.status, 503);
});

void test('an unknown network runs no scheduled work and logs a fixed code without the value', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const bindings = {
    [COLLECTOR_DB_BINDING]: createCollectorD1(),
    [COLLECTOR_NETWORK_BINDING]: 'canary-network-value',
  };
  const fetcher = (() => {
    throw new Error('no RPC call expected');
  }) as typeof fetch;
  assert.equal(await scheduledAggregation(bindings, 1000), undefined);
  assert.equal(
    await scheduledChainIndex(bindings, 1000, fetcher, () => Promise.resolve()),
    undefined,
  );
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [[COLLECTOR_NETWORK_INVALID], [COLLECTOR_NETWORK_INVALID]],
  );
});
