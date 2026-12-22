import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { UnsentOpeningError } from '@gyblos/node/batch-buyer';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

void test('a seller refused before any deposit reports its own code as never sent, with a reason to pick another seller', () => {
  const view = classifyPaidError(
    new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT),
  );
  assert.equal(view?.code, SESSION_CODES.FEE_PAYER_RENT);
  assert.equal(view?.neverSent, true);
  assert.match(view?.detail ?? '', /No funds moved.*another seller/);
});
