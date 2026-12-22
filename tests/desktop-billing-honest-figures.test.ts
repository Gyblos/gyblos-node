import assert from 'node:assert/strict';
import test from 'node:test';

import { spentDetail } from '@gyblos/desktop/spent-detail';
import { availableDetail } from '@gyblos/desktop/status-balance';
import { emptyUsdcApi } from '@gyblos/desktop/usdc-api-model';
import { emptyX402 } from '@gyblos/desktop/x402-model';

import { policy } from './support/desktop-stream';

type Input = Parameters<typeof spentDetail>[0];
const NORMAL = 'Current chat session and API keys';
const CHECKING = "Can't be shown while a payment is being checked";
const UNREADABLE = 'Spending could not be read';

function detail(patch: Partial<Input> = {}) {
  return spentDetail({
    known: false,
    settled: true,
    buyer: { policy, summary: emptyX402() },
    keys: { ...emptyUsdcApi(), policyId: policy.policyId },
    ...patch,
  });
}

void test('Available says the wallet is empty instead of ready to use', () => {
  const balance = (balanceAtomic: string | null) => ({ balanceAtomic });
  assert.equal(availableDetail(balance('0'), false), 'No USDC in your wallet');
  assert.equal(availableDetail(balance('1'), false), 'Ready to use');
  assert.equal(availableDetail(balance(null), false), 'Balance unavailable');
  assert.equal(availableDetail(null, false), 'Balance unavailable');
  assert.equal(availableDetail(balance('0'), true), 'Checking balance…');
});

void test('Spent keeps its usual detail while its figure is known', () => {
  assert.equal(detail({ known: true }), NORMAL);
});

void test('Spent says a payment is being checked when chat or key spending is under review', () => {
  const summary = { ...emptyX402(), blocked: true };
  assert.equal(detail({ buyer: { policy, summary } }), CHECKING);
  const keys = {
    ...emptyUsdcApi(),
    policyId: policy.policyId,
    snapshot: { blocked: true },
  };
  assert.equal(detail({ keys }), CHECKING);
});

void test('Spent says it could not be read when the records failed', () => {
  const failed = { ...emptyX402(), available: false, blocked: true };
  assert.equal(
    detail({ buyer: { policy, summary: failed, error: 'unavailable' } }),
    UNREADABLE,
  );
  assert.equal(
    detail({ keys: { ...emptyUsdcApi(), error: 'unavailable' } }),
    UNREADABLE,
  );
});

void test('Spent reports no failure before the first read or without a buyer', () => {
  assert.equal(detail({ settled: false }), NORMAL);
  assert.equal(detail({ keys: emptyUsdcApi() }), NORMAL);
  assert.equal(
    detail({ buyer: { policy: null, summary: emptyX402() } }),
    NORMAL,
  );
});

void test('Spent does not claim a failed read when the records were read', () => {
  const summary = emptyX402();
  assert.equal(
    detail({ buyer: { policy, summary, error: 'Response unavailable.' } }),
    NORMAL,
  );
  const previous = { ...policy, policyId: policy.payer };
  assert.equal(
    detail({ buyer: { policy, summary: { ...summary, policy: previous } } }),
    NORMAL,
  );
});
