import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { policy } from './support/desktop-stream';

void test('a zero per-response maximum keeps its unsent limit status and is not reported as a continuation limit', () => {
  const view = classifyPaidError(
    new UnsentSellerChoiceError(SESSION_CODES.LIMIT),
  );
  assert.equal(view?.code, SESSION_CODES.LIMIT);
  assert.equal(view?.status, HTTP_STATUS.serviceUnavailable);
  assert.doesNotMatch(String(view?.detail ?? ''), /continuation/i);
  const desktop = desktopBuyerFailure(
    {
      code: view?.code,
      [BUYER_API.NEVER_SENT_FIELD]: view?.neverSent,
      [BUYER_API.UNCHARGED_FIELD]: view?.uncharged,
    },
    policy,
  );
  assert.match(desktop.message, /per-request maximum/);
  assert.doesNotMatch(desktop.message, /continuation/i);
});
