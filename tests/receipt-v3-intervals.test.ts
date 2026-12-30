import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
} from '@gyblos/protocol/constants';
import {
  parseSellerReceiptV3,
  parseSplitReceiptChannel,
  RECEIPT_V3,
  receiptIntervals,
  sellerReceiptDigestV3,
  signBuyerReceiptV3,
  signSellerReceiptV3,
  splitReceiptAmounts,
  verifyReceiptV3,
  type SellerReceiptV3,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

import {
  paidBuyerRecord,
  paidReceiptFixture,
  paidRecord,
} from './support/receipt-v2';

function record(base = paidRecord()): SellerReceiptV3 {
  return {
    ...base,
    version: RECEIPT_V3.version,
    channel: { ...base.channel, cumulativeAtomic: '104', gaps: [['30', '64']] },
  };
}

void test('split channels require canonical, positive, strictly separated, bounded holes', () => {
  const valid = record().channel;
  assert.deepEqual(parseSplitReceiptChannel(valid), valid);
  const gaps = [
    [],
    null,
    '1',
    [['1']],
    [['1', '2', '3']],
    [[1, 2]],
    [['01', '2']],
    [['0', '4']],
    [['30', '30']],
    [['31', '30']],
    [['1', '105']],
    [
      ['1', '2'],
      ['2', '4'],
    ],
    [
      ['1', '3'],
      ['2', '4'],
    ],
    [
      ['10', '12'],
      ['3', '4'],
    ],
    [['1', '18446744073709551616']],
    Array.from({ length: RECEIPT_V3.maxGaps + 1 }, (_, i) => [
      String(2 * i + 1),
      String(2 * i + 2),
    ]),
  ];
  for (const value of gaps)
    assert.throws(() => parseSplitReceiptChannel({ ...valid, gaps: value }));
  assert.throws(() => parseSplitReceiptChannel({ ...valid, other: 'private' }));
  assert.throws(() =>
    parseSplitReceiptChannel({
      ...valid,
      cumulativeAtomic: '1000',
      gaps: gaps.at(-1),
    }),
  );
});

void test('a zero-cost terminal block can follow a sibling without claiming the sibling or a zero-width interval', () => {
  const base = record();
  const channel = { ...base.channel, gaps: [['70', '104']] };
  const parsed = parseSellerReceiptV3({ ...base, channel });
  assert.deepEqual(receiptIntervals(parsed.channel), [
    { baseAtomic: '0', cumulativeAtomic: '70' },
  ]);
  assert.deepEqual(splitReceiptAmounts(parsed.channel), {
    amountAtomic: '70',
    feeAtomic: '2',
  });
});

void test('split fee shares telescope on cumulative boundaries even above safe integer precision', () => {
  const start = 18_446_744_073_709_551_000n;
  const at = (offset: number) => String(start + BigInt(offset));
  const channel: SplitReceiptChannel = {
    ...paidRecord().channel,
    baseAtomic: at(0),
    cumulativeAtomic: at(104),
    gaps: [
      [at(12), at(24)],
      [at(25), at(50)],
      [at(88), at(99)],
    ],
  };
  const parsed = parseSplitReceiptChannel(channel);
  assert.deepEqual(splitReceiptAmounts(parsed), {
    amountAtomic: '56',
    feeAtomic: '1',
  });
  assert.deepEqual(
    receiptIntervals(parsed),
    [
      [0, 12],
      [24, 25],
      [50, 88],
      [99, 104],
    ].map(([a, b]) => ({ baseAtomic: at(a!), cumulativeAtomic: at(b!) })),
  );
});

void test('seller refuses incorrect charges, enclosing fees, non-block usage and oversized records', () => {
  const base = record();
  assert.deepEqual(parseSellerReceiptV3(base), base);
  for (const patch of [
    { amountAtomic: '104' },
    { feeAtomic: '4' },
    { streaming: false },
    { metering: CONTROL_METERING_MODES.DECLARED },
    { rogue: true },
  ])
    assert.throws(() => parseSellerReceiptV3({ ...base, ...patch }));
  const offset = 9_007_199_254_740_992n;
  const at = (i: number) => String(offset + BigInt(i));
  const large = {
    ...base.channel,
    baseAtomic: at(0),
    cumulativeAtomic: at(513),
    gaps: Array.from({ length: RECEIPT_V3.maxGaps }, (_, i) => [
      at(i * 2 + 1),
      at(i * 2 + 2),
    ]),
  };
  assert.deepEqual(parseSplitReceiptChannel(large), large);
  assert.throws(() => parseSellerReceiptV3({ ...base, channel: large }), {
    code: CONTROL_CODES.LIMIT,
  });
});

void test('seller and buyer signatures bind each gap, request and protocol version independently', async () => {
  const f = paidReceiptFixture();
  const base = record(f.record);
  const seller = await signSellerReceiptV3(base, f.seller.sign);
  const confirmation = {
    ...paidBuyerRecord(f.record, await sellerReceiptDigestV3(base)),
    version: RECEIPT_V3.version,
  };
  const buyer = await signBuyerReceiptV3(confirmation, f.buyer.sign);
  const pair = { seller, buyer };
  assert.deepEqual(await verifyReceiptV3(pair), pair);
  await assert.rejects(
    verifyReceiptV3({
      ...pair,
      buyer: { ...buyer, record: { ...confirmation, version: 2 } },
    }),
    { code: CONTROL_CODES.VERSION },
  );
  const altered = {
    ...base,
    channel: { ...base.channel, gaps: [['29', '63']] },
  };
  await assert.rejects(
    verifyReceiptV3({ ...pair, seller: { ...seller, record: altered } }),
    { code: CONTROL_CODES.SIGNATURE },
  );
  const changed = await signSellerReceiptV3(
    parseSellerReceiptV3(altered),
    f.seller.sign,
  );
  await assert.rejects(verifyReceiptV3({ ...pair, seller: changed }), {
    code: CONTROL_CODES.POLICY,
  });
  const mismatch = await signBuyerReceiptV3(
    { ...confirmation, requestId: '55'.repeat(16) },
    f.buyer.sign,
  );
  await assert.rejects(verifyReceiptV3({ ...pair, buyer: mismatch }), {
    code: CONTROL_CODES.POLICY,
  });
});
