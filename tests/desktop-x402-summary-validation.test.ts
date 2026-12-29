import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { MAINNET } from '@gyblos/config/network';
import { DESKTOP_X402, parseX402Summary } from '@gyblos/desktop/x402-model';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { policy } from './support/desktop-paid-chat';

const base58 = getBase58Decoder();
function signature(index: number) {
  const bytes = new Uint8Array(64);
  bytes[0] = index & 255;
  bytes[1] = (index >> 8) & 255;
  bytes[2] = (index >> 16) & 255;
  bytes[3] = (index >> 24) & 255;
  for (let byte = 4; byte < 64; byte += 1)
    bytes[byte] = (index * 31 + byte * 17 + 7) & 255;
  return base58.decode(bytes);
}
function paidRecord(index: number, changes: Record<string, unknown> = {}) {
  return {
    id: `answer-${index}`,
    sessionId: 'budget-session',
    at: 1700000000000 + index,
    chargeAtomic: '1',
    transaction: signature(index),
    free: false,
    policy,
    ...changes,
  };
}
function freeRecord(index: number, changes: Record<string, unknown> = {}) {
  return {
    id: `answer-${index}`,
    sessionId: 'budget-session',
    at: 1700000000000 + index,
    chargeAtomic: '0',
    transaction: null,
    free: true,
    policy,
    ...changes,
  };
}
function approvalRecord(index: number, changes: Record<string, unknown> = {}) {
  return {
    id: `answer-${index}`,
    sessionId: 'budget-session',
    at: 1700000000000 + index,
    chargeAtomic: '10',
    transaction: null,
    sessionApproval: {
      approvedAtomic: '10',
      cumulativeAtomic: '10',
      depositAtomic: '100',
    },
    selectedModel: policy.model,
    free: false,
    policy,
    ...changes,
  };
}
function summary(
  records: unknown[],
  spentAtomic: string,
  changes: Record<string, unknown> = {},
) {
  return {
    available: true,
    active: true,
    blocked: false,
    sessionId: 'budget-session',
    policy,
    limitAtomic: '10000',
    spentAtomic,
    records,
    ...changes,
  };
}

void test('repeated valid summaries keep the same normalized spending history', () => {
  const input = summary(
    [freeRecord(1), approvalRecord(2), paidRecord(3)],
    '11',
  );
  const first = parseX402Summary(structuredClone(input));
  const second = parseX402Summary(structuredClone(input));
  assert.deepEqual(first, second);
  assert.equal(first.records.length, 3);
  assert.equal(first.records[0]?.transaction, null);
  assert.equal(first.records[1]?.sessionApproval?.approvedAtomic, '10');
  assert.equal(first.records[1]?.selectedModel, policy.model);
  assert.equal(first.records[2]?.transaction, signature(3));
  assert.notEqual(first.records[0]?.policy, first.records[1]?.policy);
  assert.notEqual(first.records[1]?.policy, first.records[2]?.policy);
  assert.notEqual(first.records[2]?.policy, first.policy);
  first.records[1]!.policy.maxAtomic = '0';
  assert.equal(first.records[2]?.policy.maxAtomic, policy.maxAtomic);
  assert.equal(first.policy?.maxAtomic, policy.maxAtomic);
});

void test('an invalid signature is rejected repeatedly after valid signatures are cached', () => {
  const valid = summary([paidRecord(20)], '1');
  assert.doesNotThrow(() => parseX402Summary(valid));
  for (const transaction of ['0', '1'.repeat(88)]) {
    const invalid = summary([paidRecord(20, { transaction })], '1');
    for (let repeat = 0; repeat < 2; repeat += 1)
      assert.throws(
        () => parseX402Summary(invalid),
        /^Error: Invalid payment$/,
      );
  }
  assert.doesNotThrow(() => parseX402Summary(valid));
});

void test('free approval transaction and selected-model consistency rejections remain exact', () => {
  const inconsistent = [
    freeRecord(30, { transaction: signature(31) }),
    freeRecord(30, { chargeAtomic: '1' }),
    paidRecord(30, { chargeAtomic: '0', transaction: null }),
    approvalRecord(30, { transaction: signature(31) }),
    approvalRecord(30, { free: true }),
    approvalRecord(30, { chargeAtomic: '11' }),
    paidRecord(30, { selectedModel: policy.model }),
    approvalRecord(30, {
      selectedModel: 'x'.repeat(BUYER_API.MAX_MODEL_LENGTH + 1),
    }),
  ];
  for (const record of inconsistent)
    assert.throws(
      () => parseX402Summary(summary([record], '0')),
      /^Error: Invalid payment$/,
    );
});

void test('malformed and unsupported policies keep their distinct rejections when repeated', () => {
  const malformed = summary([], '0', {
    policy: { ...policy, maxAtomic: '01' },
  });
  for (let repeat = 0; repeat < 2; repeat += 1)
    assert.throws(
      () => parseX402Summary(malformed),
      /^Error: Invalid buyer policy$/,
    );
  const unsupported = summary([], '0', {
    policy: { ...policy, network: MAINNET },
  });
  for (let repeat = 0; repeat < 2; repeat += 1)
    assert.throws(
      () => parseX402Summary(unsupported),
      /^Error: Unsupported payment network$/,
    );
});

void test('a distinct current record policy is still a budget rejection', () => {
  const distinct = {
    ...policy,
    policyId: '00000000-0000-4000-8000-000000000002',
  };
  assert.throws(
    () =>
      parseX402Summary(summary([paidRecord(40, { policy: distinct })], '1')),
    /^Error: Invalid budget$/,
  );
});

void test('tampered charge totals and per-response budget excess remain rejections', () => {
  assert.throws(
    () => parseX402Summary(summary([paidRecord(41), paidRecord(42)], '3')),
    /^Error: Invalid budget$/,
  );
  assert.throws(
    () =>
      parseX402Summary(summary([paidRecord(43)], '1', { limitAtomic: '0' })),
    /^Error: Invalid budget$/,
  );
  assert.throws(
    () =>
      parseX402Summary(
        summary([paidRecord(44, { chargeAtomic: '101' })], '101'),
      ),
    /^Error: Invalid budget$/,
  );
});

void test('duplicate record IDs and overcap record lists remain rejections', () => {
  assert.throws(
    () =>
      parseX402Summary(
        summary(
          [
            paidRecord(50, { id: 'same-answer' }),
            paidRecord(51, { id: 'same-answer' }),
          ],
          '2',
        ),
      ),
    /^Error: Invalid budget$/,
  );
  const overcap = Array.from(
    { length: DESKTOP_X402.MAX_RECORDS + 1 },
    (_, index) => freeRecord(index, { id: `free-${index}` }),
  );
  assert.throws(
    () => parseX402Summary(summary(overcap, '0')),
    /^Error: Invalid session$/,
  );
});

void test('valid and invalid signatures keep their outcomes after the cache overflows', () => {
  const first = Array.from({ length: DESKTOP_X402.MAX_RECORDS }, (_, index) =>
    paidRecord(1000 + index),
  );
  assert.doesNotThrow(() =>
    parseX402Summary(summary(first, String(first.length))),
  );
  assert.doesNotThrow(() => parseX402Summary(summary([paidRecord(2000)], '1')));
  assert.doesNotThrow(() =>
    parseX402Summary(summary(first, String(first.length))),
  );
  assert.throws(
    () =>
      parseX402Summary(
        summary([paidRecord(2001, { transaction: '1'.repeat(88) })], '1'),
      ),
    /^Error: Invalid payment$/,
  );
});
