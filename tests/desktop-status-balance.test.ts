import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  requestBuyerFundingRefresh,
  subscribeBuyerFundingRefresh,
} from '@gyblos/desktop/buyer-funding-refresh';
import {
  statusBalanceAmount,
  statusBalanceLabel,
  statusRefreshMessage,
} from '@gyblos/desktop/status-balance';

void test('the status bar shows the wallet balance in USDC, rounded down to cents', () => {
  assert.equal(statusBalanceAmount('2000000'), '2.00 USDC');
  assert.equal(statusBalanceAmount('12345678'), '12.34 USDC');
  assert.equal(statusBalanceAmount('999991'), '0.99 USDC');
  assert.equal(statusBalanceAmount('999999'), '0.99 USDC');
  assert.equal(statusBalanceAmount('1005000'), '1.00 USDC');
  assert.equal(statusBalanceAmount('0'), '0.00 USDC');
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
  for (const invalid of ['1.5', '', '-1', 'abc'])
    assert.deepEqual(statusBalanceLabel({ balanceAtomic: invalid }, false), {
      text: 'Balance unavailable',
      announce: 'Balance unavailable',
    });
});

void test('the status bar toast reports a failed status refresh even when the balance was read', () => {
  assert.equal(
    statusRefreshMessage(true, true),
    'Balances and status updated',
  );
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

void test('a status bar refresh asks every mounted buyer balance reader to read again', () => {
  const seen: string[] = [];
  const first = () => {
    seen.push('first');
  };
  const second = () => {
    seen.push('second');
  };
  const stopFirst = subscribeBuyerFundingRefresh(first);
  subscribeBuyerFundingRefresh(second);
  requestBuyerFundingRefresh();
  assert.deepEqual(seen, ['first', 'second']);
  stopFirst();
  requestBuyerFundingRefresh();
  assert.deepEqual(seen, ['first', 'second', 'second']);
});

void test('the footer puts balance and Refresh before the update control and the version', async () => {
  const app = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  assert.match(
    app,
    /<span className="preview-status-end">\s*<StatusBalance[\s\S]*?<UpdateNotice\s[\s\S]*?<span className="preview-version">/,
  );
  assert.match(
    app,
    /<StatusBalance[\s\S]*?payer=\{x402\.state\.policy\?\.payer\}[\s\S]*?refreshStatus=\{x402\.refresh\}[\s\S]*?onPayments=\{\(\) => navigate\(UI_VIEW\.PAYMENTS\)\}[\s\S]*?notify=\{setToast\}\s*\/>\s*<UpdateNotice/,
  );
  const balance = await readFile(
    'apps/desktop/src/ui/StatusBalance.tsx',
    'utf8',
  );
  assert.match(balance, /useBuyerFunding\(payer, undefined, !!payer\)/);
  assert.match(balance, /aria-label="Refresh balances and status"/);
  assert.match(balance, /ArrowsClockwise/);
  assert.match(balance, /InlineSpinner/);
  assert.match(balance, /statusRefreshMessage\(/);
  assert.match(balance, /requestBuyerFundingRefresh\(\)/);
  assert.match(balance, /const busy = useRef\(false\);/);
  assert.match(balance, /disabled=\{refreshing\}/);
  const hook = await readFile('apps/desktop/src/ui/useBuyerFunding.ts', 'utf8');
  assert.match(hook, /subscribeBuyerFundingRefresh\(/);
  const x402 = await readFile('apps/desktop/src/ui/useX402.ts', 'utf8');
  assert.match(
    x402,
    /if \(runs\.current === started\) setState\(result\);\s*return true;\s*\} catch \{\s*return false;/,
  );
});
