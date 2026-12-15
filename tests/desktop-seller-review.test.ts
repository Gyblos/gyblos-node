import assert from 'node:assert/strict';
import test from 'node:test';

import { sellerReviewBlocker } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

void test('a refused seller binding or replacement offers the seller review', () => {
  assert.equal(sellerReviewBlocker(SESSION_CODES.BINDING), true);
  assert.equal(sellerReviewBlocker(SESSION_CODES.REPLACEMENT_REQUIRED), true);
});

void test('a refused seller price change offers the seller review, not billing', () => {
  assert.equal(sellerReviewBlocker(SESSION_CODES.PRICE_CHANGED), true);
});

void test('other failures and no reason keep the billing review', () => {
  assert.equal(sellerReviewBlocker(CHAT_FAILURE.DECLINED), false);
  assert.equal(sellerReviewBlocker(SESSION_CODES.CLOSED), false);
  assert.equal(sellerReviewBlocker(undefined), false);
});
