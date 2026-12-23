import assert from 'node:assert/strict';
import test from 'node:test';

import { errorDiagnostic } from '@gyblos/buyer/diagnostics';
import {
  preparationReason,
  preparationRefusal,
} from '@gyblos/buyer/session-prepare';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import { PrivateFileError } from '@gyblos/runtime/private-file';

void test('prepare-channel maps a private journal failure to its own reason', () => {
  assert.equal(
    preparationReason(new PrivateFileError()),
    PRIVATE_FILE_CODES.UNAVAILABLE,
  );
});

void test('prepare-channel falls back to the generic diagnostic for other errors', () => {
  const error = new Error('PRIVATE_SENTINEL');
  assert.equal(preparationReason(error), errorDiagnostic(error));
  assert.equal(
    preparationReason('PRIVATE_SENTINEL'),
    errorDiagnostic('PRIVATE_SENTINEL'),
  );
});

void test('the reason shown to the person is the fixed text of a refused question, never an error message', () => {
  assert.equal(
    preparationRefusal(
      new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, 'ab'.repeat(32)),
    ),
    `${SESSION_CODES.PRICE_CHANGED}. ${channelBlockerMessage(SESSION_CODES.PRICE_CHANGED)}`,
  );
  assert.equal(
    preparationRefusal(new PaymentSessionError(SESSION_CODES.LIMIT)),
    `${SESSION_CODES.LIMIT}. The payment channel or a spending limit cannot cover this question.`,
  );
  for (const error of [new Error('PRIVATE_SENTINEL'), 'PRIVATE_SENTINEL'])
    assert.equal(preparationRefusal(error), errorDiagnostic(error));
  assert.equal(
    preparationRefusal(new PrivateFileError()),
    PRIVATE_FILE_CODES.UNAVAILABLE,
  );
});
