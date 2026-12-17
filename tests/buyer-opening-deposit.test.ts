import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { openingDepositAtomic } from '@gyblos/node/session-policy';

const DEFAULT_DEPOSIT = BATCH_SESSION_DEFAULTS.maxDepositAtomic;
const MINIMUM_DEPOSIT = BATCH_SESSION_DEFAULTS.minDepositAtomic;
const QUESTION = '600000';

void test('a balance that covers the default deposit opens the default deposit', () => {
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, DEFAULT_DEPOSIT, QUESTION),
    DEFAULT_DEPOSIT,
  );
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, '2000000', QUESTION),
    DEFAULT_DEPOSIT,
  );
});

void test('a balance below the default deposit opens with the whole balance when it covers the minimum and the question', () => {
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, '999171', '10000'),
    '999171',
  );
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, '800000', QUESTION),
    '800000',
  );
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, MINIMUM_DEPOSIT, MINIMUM_DEPOSIT),
    MINIMUM_DEPOSIT,
  );
});

void test('a balance below the minimum deposit opens nothing', () => {
  assert.equal(openingDepositAtomic(DEFAULT_DEPOSIT, '9999', '1'), null);
  assert.equal(openingDepositAtomic(DEFAULT_DEPOSIT, '0', '0'), null);
});

void test('a balance below the question reservation opens nothing', () => {
  assert.equal(
    openingDepositAtomic(DEFAULT_DEPOSIT, '500000', QUESTION),
    null,
  );
});
