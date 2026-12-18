import assert from 'node:assert/strict';
import test from 'node:test';

import { offerRequest } from '@gyblos/desktop/chat-send';

const OFFER_ID = 'synthetic-offer-1';
const POLICY_ID = '00000000-0000-4000-8000-000000000001';
const SHOWN_AT_PICK = { inputAtomicPerMtok: '30', outputAtomicPerMtok: '90' };
const LATER_LIST = { inputAtomicPerMtok: '60', outputAtomicPerMtok: '90' };

void test('a paid send carries the rates shown when the model was picked', () => {
  assert.deepEqual(
    offerRequest({ offerId: OFFER_ID, prices: SHOWN_AT_PICK }, POLICY_ID),
    { offerId: OFFER_ID, policyId: POLICY_ID, shownPrices: SHOWN_AT_PICK },
  );
});

void test('a later catalog list does not change the rates a picked model sends', () => {
  const picked = { offerId: OFFER_ID, prices: SHOWN_AT_PICK };
  const listAfterRefresh = { offerId: OFFER_ID, prices: LATER_LIST };
  assert.deepEqual(offerRequest(picked, POLICY_ID).shownPrices, SHOWN_AT_PICK);
  assert.deepEqual(
    offerRequest(listAfterRefresh, POLICY_ID).shownPrices,
    LATER_LIST,
  );
});

void test('a model without an offer sends no offer fields', () => {
  assert.deepEqual(offerRequest({ prices: SHOWN_AT_PICK }, POLICY_ID), {});
});

void test('a picked offer without rates sends none, so the main process refuses it', () => {
  assert.equal(
    offerRequest({ offerId: OFFER_ID }, POLICY_ID).shownPrices,
    undefined,
  );
});
