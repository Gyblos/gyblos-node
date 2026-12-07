import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import {
  COLLECTOR_LIMITERS,
  COLLECTOR_LIMITS,
} from '@gyblos/metrics-collector/constants';
import { statsReader } from '@gyblos/metrics-collector/stats-reader';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
  type ReceiptV2,
  type SellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';

import {
  COLLECTOR_ORIGIN,
  DEVNET_CHAIN,
  fakeLimiter,
  signUpload,
} from './support/metrics-collector';
import { insertReceipt } from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { sellerUpload, T0 } from './support/receipt-upload';
import {
  paidBuyerRecord,
  paidReceiptFixture,
  receiptAddress,
} from './support/receipt-v2';

const CHANNEL = receiptAddress(4);
const PAYER = receiptAddress(5);
const DAY_MS = 86_400_000;
const FEE_BPS = 400;

type Database = ReturnType<typeof createCollectorD1>;

function collector(database: Database) {
  return createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: Object.fromEntries(
      Object.values(COLLECTOR_LIMITERS).map((name) => [name, fakeLimiter()]),
    ),
    now: () => T0,
  });
}

async function uploadPaid(
  app: ReturnType<typeof collector>,
  amountAtomic: string,
  receivedAt: number,
) {
  const { seller, buyer, record } = paidReceiptFixture();
  const fee =
    BigInt(settlementShares(amountAtomic, FEE_BPS).feeAtomic) -
    BigInt(settlementShares('0', FEE_BPS).feeAtomic);
  const priced: SellerReceiptV2 = {
    ...record,
    pricing: {
      ...record.pricing,
      network: DEVNET_CHAIN.caip2,
      asset: DEVNET_CHAIN.usdc,
    },
    amountAtomic,
    feeAtomic: String(fee),
    timing: { ...record.timing, receivedAt },
    channel: {
      channelId: CHANNEL,
      payer: PAYER,
      baseAtomic: '0',
      cumulativeAtomic: amountAtomic,
      protocolFeeBps: FEE_BPS,
    },
  };
  const receipt: ReceiptV2 = {
    seller: await signSellerReceiptV2(priced, seller.sign),
    buyer: await signBuyerReceiptV2(
      paidBuyerRecord(priced, await sellerReceiptDigestV2(priced)),
      buyer.sign,
    ),
  };
  const response = await app.request(`${COLLECTOR_ORIGIN}/v1/receipts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      await signUpload(sellerUpload(seller.nodeId, receipt), seller.sign),
    ),
  });
  assert.equal(response.status, 200);
}

function indexChannel(
  database: Database,
  terms: {
    payer?: string;
    mint?: string;
    deposit: string | null;
    gyblos?: number;
    updatedAt?: number;
  },
) {
  database.raw
    .prepare(
      `INSERT INTO collector_chain_channels (channel, payer, payee, mint, gyblos, deposit_atomic,
        last_signature, last_slot, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '', 0, ?)`,
    )
    .run(
      CHANNEL,
      terms.payer ?? PAYER,
      receiptAddress(6),
      terms.mint ?? DEVNET_CHAIN.usdc,
      terms.gyblos ?? 1,
      terms.deposit,
      terms.updatedAt ?? T0,
    );
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
function paidDays(database: Database) {
  return database
    .rows(
      'SELECT day, bilateral, amount_atomic, fee_atomic FROM collector_agg_network_daily WHERE paid = 1 ORDER BY day',
    )
    .map((row) => ({ ...row }));
}

const RECEIVED = T0 - 100_000;
const MAX = String(COLLECTOR_LIMITS.maxReceiptAtomic);

void test('a bilateral paid receipt for a channel the chain index does not hold adds nothing to authorized usage', async () => {
  const database = createCollectorD1();
  const app = collector(database);
  await uploadPaid(app, MAX, RECEIVED);
  await runAggregation(database, T0, DEVNET_CHAIN);

  assert.deepEqual(paidDays(database), [
    { day: dayOf(RECEIVED), bilateral: 1, amount_atomic: 0, fee_atomic: 0 },
  ]);
  const day = dayOf(RECEIVED);
  const response = await app.request(
    `${COLLECTOR_ORIGIN}/v1/stats/network?from=${day}&to=${day}`,
  );
  const body = (await response.json()) as {
    days: { paid: { authorizedAtomic: string; feeAtomic: string } | null }[];
  };
  assert.equal(body.days[0]!.paid!.authorizedAtomic, '0');
  assert.equal(body.days[0]!.paid!.feeAtomic, '0');
});

void test('a paid amount counts only on an indexed Gyblos channel with the same payer and mint, within its deposit', async () => {
  const fee = (amount: string) =>
    Number(settlementShares(amount, FEE_BPS).feeAtomic);
  const cases = [
    { terms: { deposit: '1000' }, amount: 1000 },
    { terms: { deposit: '999' }, amount: 0 },
    { terms: { deposit: null }, amount: 0 },
    { terms: { deposit: '1000', gyblos: 0 }, amount: 0 },
    { terms: { deposit: '1000', payer: receiptAddress(7) }, amount: 0 },
    { terms: { deposit: '1000', mint: receiptAddress(8) }, amount: 0 },
  ];
  for (const { terms, amount } of cases) {
    const database = createCollectorD1();
    indexChannel(database, terms);
    await uploadPaid(collector(database), '1000', RECEIVED);
    await runAggregation(database, T0, DEVNET_CHAIN);
    assert.deepEqual(
      paidDays(database),
      [
        {
          day: dayOf(RECEIVED),
          bilateral: 1,
          amount_atomic: amount,
          fee_atomic: amount ? fee('1000') : 0,
        },
      ],
      JSON.stringify(terms),
    );
  }
});

void test('an unrelated payer or mint receipt on the same channel does not suppress a genuine channel-backed receipt', async () => {
  const database = createCollectorD1();
  indexChannel(database, { deposit: '1000' });
  const app = collector(database);
  await uploadPaid(app, '400', RECEIVED);
  insertReceipt(database, {
    paid: true,
    payer: receiptAddress(7),
    channel: CHANNEL,
    amountAtomic: '700',
    receivedAt: RECEIVED,
  });
  insertReceipt(database, {
    paid: true,
    payer: PAYER,
    asset: receiptAddress(8),
    channel: CHANNEL,
    amountAtomic: '700',
    receivedAt: RECEIVED,
  });
  await runAggregation(database, T0, DEVNET_CHAIN);

  assert.deepEqual(paidDays(database), [
    {
      day: dayOf(RECEIVED),
      bilateral: 3,
      amount_atomic: 400,
      fee_atomic: Number(settlementShares('400', FEE_BPS).feeAtomic),
    },
  ]);
});

void test('an over-cap claim total remains over cap at large atomic values', async () => {
  const database = createCollectorD1();
  indexChannel(database, { deposit: '9007199254740992' });
  insertReceipt(database, {
    paid: true,
    payer: PAYER,
    channel: CHANNEL,
    amountAtomic: '4503599627370496',
    receivedAt: RECEIVED,
  });
  insertReceipt(database, {
    paid: true,
    payer: PAYER,
    channel: CHANNEL,
    amountAtomic: '4503599627370497',
    receivedAt: RECEIVED,
  });
  await runAggregation(database, T0, DEVNET_CHAIN);

  const row = database.rows(
    'SELECT amount_atomic = 0 AS amount_zero, fee_atomic = 0 AS fee_zero, bilateral FROM collector_agg_network_daily WHERE paid = 1',
  )[0]!;
  assert.deepEqual([row.amount_zero, row.fee_zero, row.bilateral], [1, 1, 2]);
});

void test('a channel indexed after its receipt was aggregated, or claimed past its deposit on another day, recomputes the day', async () => {
  const database = createCollectorD1();
  const app = collector(database);
  const earlier = RECEIVED - 2 * DAY_MS;
  await uploadPaid(app, '600', earlier);
  await runAggregation(database, T0, DEVNET_CHAIN);
  assert.equal(paidDays(database)[0]!.amount_atomic, 0);

  indexChannel(database, { deposit: '1000', updatedAt: T0 + 1000 });
  await runAggregation(database, T0 + 2000, DEVNET_CHAIN);
  assert.equal(paidDays(database)[0]!.amount_atomic, 600);

  await uploadPaid(app, '600', RECEIVED);
  await runAggregation(database, T0 + 3000, DEVNET_CHAIN);
  assert.deepEqual(
    paidDays(database).map((row) => [row.day, row.amount_atomic]),
    [
      [dayOf(earlier), 0],
      [dayOf(RECEIVED), 0],
    ],
  );
});
