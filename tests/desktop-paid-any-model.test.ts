import assert from 'node:assert/strict';
import { test } from 'node:test';

import { automaticOffersAvailable } from '@gyblos/desktop/announced-models';
import { emptyX402, paidSellerLimitNotice } from '@gyblos/desktop/x402-model';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { policy } from './support/desktop-paid-chat';

const connected = {
  ...policy,
  maxAtomic: '10000',
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
};

void test('the paid seller dialog raises no refusal for a paid deepseek-v4.1-flash seller', () => {
  assert.equal(paidSellerLimitNotice(connected, emptyX402()), undefined);
});

void test('Paid Auto lists a paid deepseek-v4.1-flash listing only while Paid Auto is on', () => {
  const offers = [{ name: MODEL_IDS.DEEPSEEK_V4_1_FLASH, free: false }];
  assert.equal(
    automaticOffersAvailable(MODEL_IDS.DEEPSEEK_V4_1_FLASH, offers, true),
    true,
  );
  assert.equal(
    automaticOffersAvailable(MODEL_IDS.DEEPSEEK_V4_1_FLASH, offers, false),
    false,
  );
});
