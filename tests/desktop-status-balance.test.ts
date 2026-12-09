import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  statusBalanceAmount,
  statusBalanceLabel,
} from '@gyblos/desktop/status-balance';

void test('the status bar shows the wallet balance in USDC with two decimals', () => {
  assert.equal(statusBalanceAmount('2000000'), '2.00 USDC');
  assert.equal(statusBalanceAmount('1005000'), '1.01 USDC');
  assert.equal(statusBalanceAmount('999991'), '1.00 USDC');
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
  assert.match(balance, /Balances and status updated/);
  assert.match(balance, /Balance unavailable\. Try again\./);
  assert.match(balance, /disabled=\{refreshing\}/);
});
