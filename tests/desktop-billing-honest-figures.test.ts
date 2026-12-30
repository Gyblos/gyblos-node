import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC, MAINNET } from '@gyblos/config/network';
import { chatSpentAtomic, spentDetail } from '@gyblos/desktop/spent-detail';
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

const uncertain = [{ id: 'cut', sessionId: 'cut', maxAtomic: '100' }];

void test('Spent keeps its usual detail while its figure is known', () => {
  assert.equal(detail({ known: true }), NORMAL);
});

void test('Spent says a payment is being checked when chat or key spending is under review', () => {
  const summary = { ...emptyX402(), blocked: true };
  assert.equal(detail({ buyer: { policy, summary } }), CHECKING);
  assert.equal(
    detail({ buyer: { policy, summary: { ...emptyX402(), uncertain } } }),
    CHECKING,
  );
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

const paid = (at: number, chargeAtomic: string, patch: object = {}) => ({
  id: String(at),
  sessionId: String(at),
  at,
  chargeAtomic,
  transaction: null,
  free: false,
  policy: { ...policy, mint: DEVNET_USDC, ...patch },
});
const single = {
  ...emptyX402(),
  policy: { ...policy, policyId: policy.payer },
  spentAtomic: '4000',
};

void test('Spent adds every answer paid since the app opened, also after the buyer restarts', () => {
  const summary = {
    ...single,
    records: [
      paid(10, '9000'),
      paid(20, '1000', { policyId: 'an-older-policy' }),
      paid(30, '4000', { policyId: policy.payer }),
    ],
  };
  assert.equal(chatSpentAtomic({ policy, summary }, 15), 5000n);
  assert.equal(
    chatSpentAtomic({ policy, summary: emptyX402() }, 15),
    0n,
    'nothing was paid yet',
  );
});

void test('Spent keeps the known amount after a question that was refused or stopped without a charge', () => {
  const summary = { ...single, records: [paid(20, '4000')] };
  const error = 'Response unavailable.';
  assert.equal(chatSpentAtomic({ policy, summary, error }, 15), 4000n);
});

void test('Spent never adds what another wallet or network paid', () => {
  const summary = {
    ...single,
    records: [
      paid(20, '1000', { payer: 'another wallet' }),
      paid(21, '2000', { network: MAINNET }),
      paid(22, '4000'),
    ],
  };
  assert.equal(chatSpentAtomic({ policy, summary }, 15), 4000n);
});

void test('Spent follows the chat budget while one is active and stays unknown under review', () => {
  const budget = {
    ...emptyX402(),
    active: true,
    policy,
    spentAtomic: '3000',
    records: [paid(20, '1000'), paid(30, '3000')],
  };
  assert.equal(chatSpentAtomic({ policy, summary: budget }, 15), 3000n);
  assert.equal(
    chatSpentAtomic(
      { policy: { ...policy, policyId: policy.payer }, summary: budget },
      15,
    ),
    null,
  );
  for (const summary of [
    { ...single, blocked: true },
    { ...single, available: false },
    { ...single, uncertain },
  ])
    for (const error of [undefined, 'Response unavailable.'])
      assert.equal(chatSpentAtomic({ policy, summary, error }, 15), null);
  assert.equal(chatSpentAtomic({ policy: null, summary: single }, 15), null);
});
