import assert from 'node:assert/strict';
import test from 'node:test';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

const failures = [
  new PaymentSessionError(SESSION_CODES.UNAVAILABLE),
  new BatchChannelError(SESSION_CODES.UNAVAILABLE),
];

void test('a channel failure before the question is written says it was never sent', () => {
  for (const error of failures) {
    const view = classifyPaidError(error, { paid: true, dispatched: false });
    assert.equal(view?.code, SESSION_CODES.UNAVAILABLE);
    assert.equal(view.neverSent, true);
  }
});

void test('a channel failure after the question is written, or without that record, never claims it was not sent', () => {
  for (const error of failures)
    for (const dispatch of [{ paid: true, dispatched: true }, undefined])
      assert.equal(classifyPaidError(error, dispatch)?.neverSent, false);
});

void test('a remote failure keeps the seller answer uncertain', () => {
  const remote = new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL, true);
  assert.equal(
    classifyPaidError(remote, { paid: true, dispatched: true })?.neverSent,
    false,
  );
});

void test('every payment channel failure has a sentence, not only a code', () => {
  for (const code of Object.values(SESSION_CODES)) {
    const reason = chatErrorReason(code);
    assert.ok(reason && reason !== code, code);
  }
});
