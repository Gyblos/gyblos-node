import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

void test('only the long-lived balance readers follow a status bar refresh', async () => {
  const read = (path: string) =>
    readFile(`apps/desktop/src/ui/${path}`, 'utf8');
  const hook = await read('useBuyerFunding.ts');
  assert.match(hook, /followRefresh = false,/);
  assert.match(hook, /subscribeBuyerFundingRefresh\(/);
  assert.match(hook, /createBuyerFundingReads/);
  assert.doesNotMatch(hook, /generation\.current !== id\)\s*return null/);
  assert.match(await read('Payments.tsx'), /followRefresh: true/);
  assert.match(await read('SellerRecovery.tsx'), /followRefresh: true/);
  assert.match(await read('useChatFunding.ts'), /followRefresh: true/);
  for (const path of [
    'ExhaustedTurn.tsx',
    'ShortWalletTurn.tsx',
    'PaidSellerDialog.tsx',
    'SellerChannelReview.tsx',
    'BuyerFunding.tsx',
  ])
    assert.doesNotMatch(await read(path), /followRefresh/, path);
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
  assert.match(
    balance,
    /useBuyerFunding\(payer, undefined, !!payer, \{\s*followRefresh: true,/,
  );
  assert.match(balance, /aria-label="Refresh balances and status"/);
  assert.match(balance, /ArrowsClockwise/);
  assert.match(balance, /InlineSpinner/);
  assert.match(balance, /statusRefreshMessage\(status, statusBalanceKnown\(/);
  assert.match(balance, /requestBuyerFundingRefresh\(\)/);
  assert.match(balance, /const busy = useRef\(false\);/);
  assert.match(balance, /disabled=\{refreshing\}/);
  const x402 = await readFile('apps/desktop/src/ui/useX402.ts', 'utf8');
  assert.match(
    x402,
    /if \(runs\.current === started\) setState\(result\);\s*return true;\s*\} catch \{\s*return false;/,
  );
});

void test('a picked seller whose channel is being prepared is watched by the chat', async () => {
  const app = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  assert.match(
    app,
    /\.prepareChannel\(offerId\)\s*\.then\(\(accepted\) => \{\s*if \(accepted\) setPreparedAt\(Date\.now\(\)\);/,
  );
  assert.match(app, /preparedAt=\{preparedAt\}/);
});

void test('the balance is read again after a paid request ends and when channel money changes', async () => {
  const read = (path: string) =>
    readFile(`apps/desktop/src/ui/${path}`, 'utf8');
  const app = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  assert.match(app, /<StatusBalance[\s\S]*?buyerBusy=\{x402\.busy\}/);
  assert.match(
    await read('StatusBalance.tsx'),
    /rereadOn: buyerBusy \? null : 'idle'/,
  );
  assert.match(
    await read('Payments.tsx'),
    /rereadOn: channelMoneyKey\(channels\.list\)/,
  );
  assert.match(
    await read('Chat.tsx'),
    /useChatFunding\(\{\s*active: active && usingX402,\s*payer,\s*offerId: model\.offerId,\s*busy: !!x402\?\.busy,\s*preparedAt,\s*\}\)/,
  );
  const hook = await read('useBuyerFunding.ts');
  assert.match(hook, /withSharedBalance\(/);
  assert.match(hook, /useSyncExternalStore\(/);
});
