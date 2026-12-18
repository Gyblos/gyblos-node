import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET } from '@gyblos/config/network';
import {
  shortWalletNotice,
  shortWalletRefreshed,
} from '@gyblos/desktop/funding-model';
import { shortWalletStatus } from '@gyblos/desktop/funding-short-wallet';

void test('a short-wallet turn opens a channel with any balance at the minimum deposit or more', () => {
  const deposit = '1000000';
  assert.deepEqual(shortWalletStatus('500000', deposit, DEVNET), {
    enough: true,
    text: shortWalletRefreshed('500000', DEVNET),
  });
  assert.deepEqual(shortWalletStatus('10000', deposit, DEVNET), {
    enough: true,
    text: shortWalletRefreshed('10000', DEVNET),
  });
  assert.deepEqual(shortWalletStatus(deposit, deposit, DEVNET), {
    enough: true,
    text: shortWalletRefreshed(deposit, DEVNET),
  });
});

void test('a short-wallet turn below the minimum deposit asks for the minimum', () => {
  assert.deepEqual(shortWalletStatus('9999', '1000000', DEVNET), {
    enough: false,
    text: shortWalletNotice('10000', '9999', DEVNET),
  });
  assert.deepEqual(shortWalletStatus('0', '1000000', DEVNET), {
    enough: false,
    text: shortWalletNotice('10000', '0', DEVNET),
  });
});
