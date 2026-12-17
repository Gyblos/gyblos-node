import assert from 'node:assert/strict';
import { test } from 'node:test';

import { poolRefusalOf } from '@gyblos/desktop/funding-model';
import {
  channelLimitView,
  POOL_NOTICE,
  poolNotice,
} from '@gyblos/desktop/paid-pick';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';

const DEPOSIT = '20000';

void test('a partly used channel shows the limit with its full committed deposit, so the offered minimum is accepted', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.LIMIT,
    opening: false,
    limitAtomic: '39000',
    committedAtomic: DEPOSIT,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.LIMIT);
  assert.equal(
    channelLimitView({
      limitAtomic: '39000',
      committedAtomic: DEPOSIT,
      depositAtomic: DEPOSIT,
    }).minimumAtomic,
    '40000',
  );
});

void test('a locked retired generation counts in the committed deposit of the limit notice', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.LIMIT,
    opening: false,
    limitAtomic: '45000',
    committedAtomic: '30000',
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.LIMIT);
  assert.equal(
    channelLimitView({
      limitAtomic: '45000',
      committedAtomic: '30000',
      depositAtomic: DEPOSIT,
    }).minimumAtomic,
    '50000',
  );
});

void test('a limit already at the offered minimum does not show the limit notice again', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.LIMIT,
    opening: false,
    limitAtomic: '40000',
    committedAtomic: DEPOSIT,
    depositAtomic: DEPOSIT,
  });
  assert.notEqual(notice, POOL_NOTICE.LIMIT);
});

void test('without a limit a request in progress with another seller is pending, never the limit', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.PENDING,
    opening: false,
    limitAtomic: undefined,
    committedAtomic: undefined,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.PENDING);
});

void test('a pending request with a channel really opening shows the opening notice', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.PENDING,
    opening: true,
    limitAtomic: undefined,
    committedAtomic: undefined,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.OPENING);
});

void test('an own channel that is not closed is the seller channel notice, even with a limit set', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL,
    opening: false,
    limitAtomic: '50000',
    committedAtomic: DEPOSIT,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.SELLER_CHANNEL);
});

void test('a missing reason falls to the neutral notice, never to the limit, even with a limit set', () => {
  const notice = poolNotice({
    refusal: undefined,
    opening: false,
    limitAtomic: '39000',
    committedAtomic: DEPOSIT,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.NEUTRAL);
});

void test('a limit reason without a committed amount falls to the neutral notice', () => {
  const notice = poolNotice({
    refusal: BUYER_POOL_REFUSAL.LIMIT,
    opening: false,
    limitAtomic: '39000',
    committedAtomic: undefined,
    depositAtomic: DEPOSIT,
  });
  assert.equal(notice, POOL_NOTICE.NEUTRAL);
});

void test('the host accepts only the closed pool reasons and drops anything else', () => {
  assert.equal(
    poolRefusalOf(BUYER_POOL_REFUSAL.LIMIT),
    BUYER_POOL_REFUSAL.LIMIT,
  );
  assert.equal(
    poolRefusalOf(BUYER_POOL_REFUSAL.PENDING),
    BUYER_POOL_REFUSAL.PENDING,
  );
  assert.equal(poolRefusalOf('bogus'), undefined);
  assert.equal(poolRefusalOf('Limit'), undefined);
  assert.equal(poolRefusalOf(undefined), undefined);
  assert.equal(poolRefusalOf(7), undefined);
});
