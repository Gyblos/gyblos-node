import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FREE_EXECUTION_CODES,
  P2P_ROLES,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import { signSellerReceipt } from '@gyblos/protocol/receipt';
import { TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';

import {
  compareServiceEvidence,
  serviceEvidence,
} from '../support/concurrency-load/service-evidence';
import { telemetryEvents } from '../support/receipt-fixture';
import { freePair, paidPair } from '../support/receipt-upload';
import { receiptAddress } from '../support/receipt-v2';

void test('the collector counts a signed request once across upgrades, retransmissions and both peers', async () => {
  const paid = await paidPair();
  const free = await freePair();
  const channel = {
    channelId: receiptAddress(4),
    heldAtomic: '9007199254740993',
  };
  const first = { seller: paid.receipt.seller };
  const before = await serviceEvidence({
    receipts: [first, free.receipt],
    deposits: [channel],
  });
  assert.equal(before.requests[0]?.verifiedAtomic, null);
  const after = await serviceEvidence({
    receipts: [first, paid.receipt, paid.receipt, first, free.receipt],
    deposits: [channel, channel],
  });
  assert.equal(after.summary.requests, 2);
  assert.equal(after.summary.verifiedAtomic, '70');
  assert.equal(after.summary.openDepositsAtomic, channel.heldAtomic);
  assert.equal(after.summary.openChannels, 1);
  assert.equal(after.summary.cacheMeasured, 0);
  assert.equal(after.summary.cacheUnknown, 2);
  assert.deepEqual(
    after.requests.map((request) => request.verifiedAtomic),
    ['70', '0'],
  );
  assert.equal(after.requests[0]?.totalMs, 40);
  const comparison = compareServiceEvidence(before, after);
  assert.equal(comparison.before.verifiedAtomic, '0');
  assert.equal(comparison.after.verifiedAtomic, '70');
  assert.equal(comparison.change.verifiedAtomic, '70');
  assert.equal(comparison.change.openDepositsAtomic, '0');
  const output = JSON.stringify({ before, after, comparison });
  const { record, signature } = paid.receipt.seller;
  for (const secret of [
    channel.channelId,
    record.owner,
    record.buyerNodeId,
    record.sellerNodeId,
    record.requestId,
    record.requestDigest,
    record.channel.payer,
    signature,
  ])
    assert.ok(!output.includes(secret));
});

void test('cancellations include elapsed time, repeated terminal events and receipts share one request', async () => {
  const { receipt, seller } = await freePair();
  const record = {
    ...receipt.seller.record,
    outcome: RECEIPT_OUTCOMES.CANCELLED,
    code: FREE_EXECUTION_CODES.CANCELLED,
    finishReason: null,
  };
  const signed = { seller: await signSellerReceipt(record, seller.sign) };
  const failed = telemetryEvents().find(
    (event) => event.type === TELEMETRY_EVENTS.FAILED,
  )!;
  const cancelled = {
    ...failed,
    code: FREE_EXECUTION_CODES.CANCELLED,
    buyerNodeId: record.buyerNodeId,
    sellerNodeId: record.sellerNodeId,
    requestId: record.requestId,
    totalMs: 71,
    prompt: 'synthetic-canary',
    authorization: 'synthetic-canary',
  };
  const result = await serviceEvidence({
    receipts: [signed],
    deposits: [],
    events: [
      cancelled,
      cancelled,
      { ...cancelled, requestId: '11'.repeat(16) },
    ],
  });
  assert.equal(result.summary.requests, 2);
  assert.equal(result.summary.cancelled, 2);
  assert.equal(result.requests[1]?.cancelledAfterMs, 71);
  assert.equal(result.requests[1]?.verifiedAtomic, null);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-canary/);
});

void test('a measured zero contributes to cache coverage, absent counts remain unknown', async () => {
  const event = telemetryEvents().find(
    (row) => row.type === TELEMETRY_EVENTS.COMPLETED,
  )!;
  const events = [undefined, 0, 3].map((cached, index) => ({
    ...event,
    requestId: String(index).repeat(32),
    usage: {
      ...event.usage,
      ...(cached !== undefined && { cachedInputTokens: cached }),
    },
  }));
  const result = await serviceEvidence({ receipts: [], deposits: [], events });
  assert.deepEqual(
    result.requests.map((row) => row.cachedInputTokens),
    [null, 0, 3],
  );
  assert.equal(result.summary.cacheMeasured, 2);
  assert.equal(result.summary.cacheUnknown, 1);
  assert.equal(result.summary.cachedInputTokens, 3);
  assert.equal(result.summary.measuredInputTokens, 14);
  assert.equal(result.summary.verifiedAtomic, '0');
  await assert.rejects(
    serviceEvidence({
      receipts: [],
      deposits: [],
      events: [
        {
          ...event,
          usage: Object.assign({}, event.usage, { cachedInputTokens: 8 }),
        },
      ],
    }),
  );
});

void test('invalid signatures, conflicting deposits and oversized inputs cannot become accounting totals', async () => {
  const { receipt } = await paidPair();
  const deposit = { channelId: receiptAddress(4), heldAtomic: '88' };
  await assert.rejects(
    serviceEvidence({
      receipts: [
        receipt,
        {
          ...receipt,
          seller: { ...receipt.seller, signature: 'ff'.repeat(64) },
        },
      ],
      deposits: [],
    }),
  );
  await assert.rejects(
    serviceEvidence({
      receipts: [],
      deposits: [deposit, { ...deposit, heldAtomic: '99' }],
    }),
  );
  await assert.rejects(
    serviceEvidence({ receipts: new Array(1_000_000), deposits: [] }),
  );
});

void test('a local measurement survives a signed base receipt and a replay without cache counts', async () => {
  const { receipt } = await paidPair();
  const { record } = receipt.seller;
  const event = telemetryEvents().find(
    (row) => row.type === TELEMETRY_EVENTS.COMPLETED,
  )!;
  const completed = {
    ...event,
    requestId: record.requestId,
    sellerNodeId: record.sellerNodeId,
    buyerNodeId: record.buyerNodeId,
    usage: record.usage,
  };
  const measured = {
    ...completed,
    usage: { ...record.usage, cachedInputTokens: 1 },
  };
  for (const events of [
    [completed, measured],
    [measured, completed],
  ]) {
    const report = await serviceEvidence({
      receipts: [receipt],
      deposits: [],
      events,
    });
    assert.equal(report.summary.requests, 1);
    assert.equal(report.summary.cacheMeasured, 1);
    assert.equal(report.summary.cachedInputTokens, 1);
    assert.equal(report.summary.measuredInputTokens, 2);
    assert.equal(report.summary.verifiedAtomic, '70');
  }
});

void test('a buyer cancellation and seller measurement retain elapsed time and cache in either order', async () => {
  const { receipt } = await paidPair();
  const { record } = receipt.seller;
  const key = {
    requestId: record.requestId,
    sellerNodeId: record.sellerNodeId,
    buyerNodeId: record.buyerNodeId,
  };
  const cancelled = {
    ...telemetryEvents().find(
      (event) => event.type === TELEMETRY_EVENTS.FAILED,
    )!,
    ...key,
    role: P2P_ROLES.BUYER,
    code: FREE_EXECUTION_CODES.CANCELLED,
    totalMs: 31,
  };
  const measured = {
    ...telemetryEvents().find(
      (event) => event.type === TELEMETRY_EVENTS.COMPLETED,
    )!,
    ...key,
    usage: { ...record.usage, cachedInputTokens: 1 },
  };
  for (const events of [
    [cancelled, measured],
    [measured, cancelled],
  ]) {
    const report = await serviceEvidence({
      receipts: [receipt],
      deposits: [],
      events,
    });
    assert.equal(report.summary.requests, 1);
    assert.equal(report.summary.cancelled, 1);
    assert.equal(report.requests[0]?.cancelledAfterMs, 31);
    assert.equal(report.requests[0]?.totalMs, record.timing.totalMs);
    assert.equal(report.summary.cacheMeasured, 1);
    assert.equal(report.requests[0]?.cachedInputTokens, 1);
    assert.equal(report.summary.verifiedAtomic, record.amountAtomic);
  }
  const mismatch = {
    ...measured,
    usage: { ...measured.usage, inputTokens: record.usage.inputTokens + 1 },
  };
  const unmatched = await serviceEvidence({
    receipts: [receipt],
    deposits: [],
    events: [cancelled, mismatch],
  });
  assert.equal(unmatched.summary.cacheUnknown, 1);
  assert.equal(unmatched.requests[0]?.cachedInputTokens, null);
});
