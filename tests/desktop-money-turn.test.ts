import assert from 'node:assert/strict';
import test from 'node:test';

import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { MONEY_TURN_ACTION, moneyTurn } from '@gyblos/desktop/money-turn';
import {
  NEVER_SENT_REASON,
  neverSentCopy,
  neverSentReasonOf,
} from '@gyblos/desktop/never-sent';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { policy } from './support/desktop-stream';

const { CHANNELS, SELLERS, EDIT } = MONEY_TURN_ACTION;

function turn(code: string, neverSent: boolean, free = false, text = '') {
  const failure: {
    error?: string;
    failureReason?: Parameters<typeof moneyTurn>[0]['failureReason'];
  } = actionFailure(
    X402_ACTION.SEND,
    false,
    desktopBuyerFailure(
      { code, [BUYER_API.NEVER_SENT_FIELD]: neverSent },
      policy,
    ),
  );
  return moneyTurn({
    failureReason: failure.failureReason ?? CHAT_FAILURE.INTERRUPTED,
    model: { id: 'm', name: 'm', free },
    text,
  });
}

void test('a channel that could not be confirmed says nothing was sent and where the deposit may be', () => {
  assert.deepEqual(turn(SESSION_CODES.STATUS_UNKNOWN, true), {
    text: "We couldn't confirm your channel with this seller. This attempt was not sent or charged. Your deposit may already be in the channel.",
    actions: [CHANNELS, SELLERS],
  });
});

void test('a payment that could not be prepared does not blame the seller or model', () => {
  assert.deepEqual(turn(SESSION_CODES.UNAVAILABLE, true), {
    text: 'The payment could not be prepared. Your question was not sent or charged. Your deposit may already be in a channel.',
    actions: [CHANNELS, EDIT],
  });
});

void test('a paid question with no answer says the charge is not known yet', () => {
  const expected = {
    text: "No answer arrived. We don't know yet if it was charged. Check your channels before sending it again.",
    actions: [CHANNELS],
  };
  for (const code of [
    SESSION_CODES.STATUS_UNKNOWN,
    SESSION_CODES.UNAVAILABLE,
    PAID_EXECUTION_CODES.ENGINE,
  ])
    assert.deepEqual(turn(code, false), expected, code);
});

void test('a paid answer cut in the middle keeps its interrupted message', () => {
  assert.equal(
    turn(SESSION_CODES.UNAVAILABLE, false, false, 'half an'),
    undefined,
  );
});

void test('a free question never talks about payments, deposits or channels', () => {
  assert.equal(turn(SESSION_CODES.STATUS_UNKNOWN, true, true), undefined);
  assert.equal(turn(SESSION_CODES.UNAVAILABLE, true, true), undefined);
  assert.equal(turn(SESSION_CODES.UNAVAILABLE, false, true), undefined);
});

void test('other refusals keep their own reason', () => {
  for (const code of [
    SESSION_CODES.CLOSED,
    SESSION_CODES.OPENING_PENDING,
    SESSION_CODES.FEE_PAYER_RENT,
    PAID_EXECUTION_CODES.EXPIRED,
    PAID_EXECUTION_CODES.ENGINE,
  ])
    assert.equal(turn(code, true), undefined, code);
});

void test('only a payment that could not be prepared leaves the seller-unavailable reason', () => {
  const reason = neverSentReasonOf(SESSION_CODES.UNAVAILABLE);
  assert.equal(reason, NEVER_SENT_REASON.NOT_PREPARED);
  assert.match(neverSentCopy(reason) ?? '', /^The payment could not be/);
  assert.equal(
    neverSentReasonOf(PAID_EXECUTION_CODES.INTERNAL),
    NEVER_SENT_REASON.SELLER_UNAVAILABLE,
  );
});
