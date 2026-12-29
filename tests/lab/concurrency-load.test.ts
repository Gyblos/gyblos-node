import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LOAD_ENGINES,
  LOAD_PAYMENTS,
} from '../support/concurrency-load/constants';
import { loadOptions, runLoad } from '../support/concurrency-load/runner';

void test('simultaneous buyers of a real seller get their own answer and matching receipts', async () => {
  const { report, problems } = await runLoad({
    ...loadOptions([]),
    engine: LOAD_ENGINES.PACED,
    payment: LOAD_PAYMENTS.PAID,
    buyers: 2,
    rounds: 1,
    maxTokens: 8,
    pacedMs: 20,
    limit: 1,
  });
  assert.ok(report.answered >= 1, JSON.stringify(report.errors));
  assert.equal(report.enginePeak, 1);
  assert.deepEqual(report.checks, {
    textMismatches: [],
    tokenDifferences: [],
    receiptsMissing: [],
    receiptsWithoutAnswer: [],
    limitExceeded: false,
    paidAnswers: report.answered,
    channelTotalsWrong: 0,
  });
  assert.deepEqual(problems, []);
});

void test('a seller with a limit of 3 in config.toml answers three paying buyers at once', async () => {
  const { report, services, receipts, afterLoad, problems } = await runLoad({
    ...loadOptions([]),
    engine: LOAD_ENGINES.PACED,
    payment: LOAD_PAYMENTS.PAID,
    buyers: 3,
    rounds: 2,
    maxTokens: 64,
    pacedMs: 50,
    limit: 3,
  });
  assert.deepEqual(report.errors, {});
  assert.equal(report.enginePeak, 3);
  assert.equal(receipts.stored, receipts.expected);
  assert.equal(services.summary.requests, 12);
  assert.equal(services.summary.cancelled, 0);
  assert.equal(services.summary.openChannels, 3);
  assert.ok(BigInt(services.summary.openDepositsAtomic) > 0n);
  assert.ok(BigInt(services.summary.verifiedAtomic) > 0n);
  assert.ok(
    BigInt(services.summary.verifiedAtomic) <
      BigInt(services.summary.openDepositsAtomic),
  );
  assert.deepEqual(report.checks, {
    textMismatches: [],
    tokenDifferences: [],
    receiptsMissing: [],
    receiptsWithoutAnswer: [],
    limitExceeded: false,
    paidAnswers: 6,
    channelTotalsWrong: 0,
  });
  assert.deepEqual(problems, []);
  const settled = { channels: 1, reservedAtomic: '0', unresolved: 0 };
  assert.deepEqual(
    afterLoad.map(({ answered, errors, before, after }) => ({
      answered,
      errors,
      before,
      after,
    })),
    [0, 1, 2].map(() => ({
      answered: true,
      errors: [],
      before: settled,
      after: settled,
    })),
  );
});
