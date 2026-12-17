import assert from 'node:assert/strict';
import test from 'node:test';

import { isSellerRefusal, NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';

void test('only a fee payer that cannot pay a channel is a seller refusal, so only it offers Review sellers', () => {
  assert.equal(isSellerRefusal(NEVER_SENT_REASON.FEE_PAYER_RENT), true);
  for (const reason of [
    NEVER_SENT_REASON.DEPOSIT_ABSENT,
    NEVER_SENT_REASON.DEPOSIT_PENDING,
    NEVER_SENT_REASON.SELLER_UNAVAILABLE,
    NEVER_SENT_REASON.SELLER_PRICE,
    NEVER_SENT_REASON.NOT_SENT,
  ]) {
    assert.equal(isSellerRefusal(reason), false, reason);
  }
});
