import assert from 'node:assert/strict';
import test from 'node:test';

import {
  requestBuyerFundingRefresh,
  subscribeBuyerFundingRefresh,
} from '@gyblos/desktop/buyer-funding-refresh';
import {
  statusBalanceDigits,
  statusBalanceKnown,
  statusBalanceLabel,
  statusRefreshMessage,
} from '@gyblos/desktop/status-balance';

const shown = (atomic: string) =>
  statusBalanceLabel({ balanceAtomic: atomic }, false).text;

void test('the status bar shows the wallet balance in USDC, rounded down to cents', () => {
  assert.equal(shown('2000000'), '2.00 USDC');
  assert.equal(shown('12345678'), '12.34 USDC');
  assert.equal(shown('999991'), '0.99 USDC');
  assert.equal(shown('999999'), '0.99 USDC');
  assert.equal(shown('1005000'), '1.00 USDC');
  assert.equal(shown('0'), '0.00 USDC');
});

void test('the Overview Available card shows the status bar amount without its unit', () => {
  assert.equal(statusBalanceDigits({ balanceAtomic: '12345678' }), '12.34');
  assert.equal(statusBalanceDigits({ balanceAtomic: '0' }), '0.00');
  assert.equal(statusBalanceDigits({ balanceAtomic: null }), null);
  assert.equal(statusBalanceDigits(null), null);
});

void test('the status bar balance names unknown states instead of showing a number', () => {
  assert.deepEqual(statusBalanceLabel({ balanceAtomic: '2000000' }, false), {
    text: '2.00 USDC',
    announce: '2.00 USDC available',
  });
  assert.deepEqual(statusBalanceLabel({ balanceAtomic: null }, true), {
    text: 'Checking balance…',
    announce: 'Checking balance',
  });
  assert.deepEqual(statusBalanceLabel(null, true), {
    text: 'Checking balance…',
    announce: 'Checking balance',
  });
  assert.deepEqual(statusBalanceLabel(null, false), {
    text: 'Balance unavailable',
    announce: 'Balance unavailable',
  });
  for (const invalid of ['1.5', '', '-1', 'abc', '9'.repeat(21)])
    assert.deepEqual(statusBalanceLabel({ balanceAtomic: invalid }, false), {
      text: 'Balance unavailable',
      announce: 'Balance unavailable',
    });
});

void test('one predicate decides whether a balance is known for the label and the toast', () => {
  assert.equal(statusBalanceKnown({ balanceAtomic: '2000000' }), true);
  assert.equal(statusBalanceKnown({ balanceAtomic: '1.5' }), false);
  assert.equal(statusBalanceKnown({ balanceAtomic: null }), false);
  assert.equal(statusBalanceKnown(null), false);
});

void test('the status bar toast reports a failed status refresh even when the balance was read', () => {
  assert.equal(statusRefreshMessage(true, true), 'Balances and status updated');
  assert.equal(
    statusRefreshMessage(true, false),
    'Balance unavailable. Try again.',
  );
  assert.equal(
    statusRefreshMessage(false, true),
    'Status could not be refreshed. Try again.',
  );
  assert.equal(
    statusRefreshMessage(false, false),
    'Status could not be refreshed. Try again.',
  );
});

void test('a status bar refresh asks every subscribed buyer balance reader to read again', () => {
  const seen: string[] = [];
  const first = () => {
    seen.push('first');
  };
  const second = () => {
    seen.push('second');
  };
  const stopFirst = subscribeBuyerFundingRefresh(first);
  const stopSecond = subscribeBuyerFundingRefresh(second);
  requestBuyerFundingRefresh();
  assert.deepEqual(seen, ['first', 'second']);
  stopFirst();
  requestBuyerFundingRefresh();
  assert.deepEqual(seen, ['first', 'second', 'second']);
  stopSecond();
});
