import assert from 'node:assert/strict';
import test from 'node:test';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { UnsentOpeningError } from '@gyblos/node/batch-buyer';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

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

void test('evidence that something reached the seller outweighs a missing dispatch mark', () => {
  for (const error of [
    new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL, true),
    new BatchClientError(SESSION_CODES.UNAVAILABLE, true),
    new BatchClientError(PAID_EXECUTION_CODES.CANCELLED, true, true),
  ])
    assert.equal(
      classifyPaidError(error, { paid: true, dispatched: false })?.neverSent,
      false,
      error.name,
    );
});

void test('a failure outside a registered paid attempt does not claim it was never sent', () => {
  for (const error of failures)
    assert.equal(
      classifyPaidError(error, { paid: false, dispatched: false })?.neverSent,
      false,
    );
});

void test('what a seller answers never becomes a statement about the deposit or an invitation to resend', () => {
  for (const code of [
    SESSION_CODES.OPENING_ABSENT,
    SESSION_CODES.OPENING_PENDING,
    SESSION_CODES.OPENING_RETURNED,
    SESSION_CODES.UNAVAILABLE,
  ]) {
    const view = classifyPaidError(new BatchClientError(code, true, true), {
      paid: true,
      dispatched: true,
    });
    const text = view?.detail ?? chatErrorReason(code) ?? '';
    assert.notEqual(text, '');
    assert.doesNotMatch(text, /funds|deposit|wallet|again/i, code);
  }
});

void test('the buyer explains its own check of the deposit', () => {
  const detail = (code: ConstructorParameters<typeof UnsentOpeningError>[0]) =>
    classifyPaidError(new UnsentOpeningError(code))?.detail ?? '';
  assert.match(detail(SESSION_CODES.OPENING_ABSENT), /holds no deposit/);
  assert.doesNotMatch(
    detail(SESSION_CODES.OPENING_PENDING),
    /has not confirmed/,
  );
  assert.match(detail(SESSION_CODES.OPENING_PENDING), /ask the same seller/);
  assert.match(
    detail(SESSION_CODES.OPENING_RETURNED),
    /returned to the wallet/,
  );
});

void test('every payment channel failure has a sentence, not only a code', () => {
  for (const code of Object.values(SESSION_CODES)) {
    const reason = chatErrorReason(code);
    assert.ok(reason && reason !== code, code);
  }
});
