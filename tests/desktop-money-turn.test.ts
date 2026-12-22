import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BuyerSessionRequired,
  desktopBuyerFailure,
} from '@gyblos/desktop/buyer-error';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { MONEY_COPY } from '@gyblos/desktop/money-copy';
import { MONEY_TURN_ACTION, moneyTurn } from '@gyblos/desktop/money-turn';
import {
  NEVER_SENT_REASON,
  neverSentCopy,
  neverSentReasonOf,
} from '@gyblos/desktop/never-sent';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import {
  emptyX402,
  PaidSellerLimitError,
  parseX402Result,
  X402_ACTION,
} from '@gyblos/desktop/x402-model';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { policy } from './support/desktop-stream';

const { CHANNELS, SELLERS, EDIT } = MONEY_TURN_ACTION;

type Reported = Pick<ReturnType<typeof parseX402Result>, 'failureReason'>;

function reported(error: Error, blocked = false): Reported {
  return parseX402Result({
    summary: { ...emptyX402(), blocked },
    policy: null,
    ...actionFailure(X402_ACTION.SEND, blocked, error),
  });
}
function refusal(code: string, neverSent: boolean) {
  return desktopBuyerFailure(
    { code, [BUYER_API.NEVER_SENT_FIELD]: neverSent },
    policy,
  );
}
function shown({ failureReason }: Reported, free = false, text = '') {
  return moneyTurn({
    failureReason: failureReason ?? CHAT_FAILURE.INTERRUPTED,
    model: { id: 'm', name: 'm', free },
    text,
  });
}
function turn(code: string, neverSent: boolean, free = false, text = '') {
  return shown(reported(refusal(code, neverSent)), free, text);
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

void test('a question the buyer never sent keeps its reason up to the chat', () => {
  for (const code of [
    ...Object.values(SESSION_CODES),
    ...Object.values(PAID_BUYER_CODES),
    ...Object.values(PAID_EXECUTION_CODES),
  ]) {
    const { failureReason } = reported(refusal(code, true));
    assert.notEqual(failureReason, undefined, code);
    assert.notEqual(shown({ failureReason })?.text, MONEY_COPY.noAnswer, code);
  }
});

void test('a question never sent while another payment is under review is not called uncertain', () => {
  assert.equal(
    shown(reported(refusal(SESSION_CODES.STATUS_UNKNOWN, true), true))?.text,
    MONEY_COPY.unconfirmed,
  );
  assert.equal(
    reported(refusal(PAID_BUYER_CODES.UNRESOLVED, true), true).failureReason,
    NEVER_SENT_REASON.PAYMENT_REVIEW,
  );
  assert.equal(
    shown(reported(refusal(SESSION_CODES.STATUS_UNKNOWN, false), true))?.text,
    MONEY_COPY.noAnswer,
  );
});

void test('a question the app stopped before sending is not called uncertain', () => {
  for (const error of [
    new PaidSellerLimitError('Select the seller again.'),
    new BuyerSessionRequired(),
  ])
    for (const blocked of [false, true])
      assert.equal(
        reported(error, blocked).failureReason,
        CHAT_FAILURE.NOT_SENT,
      );
});

void test('an error that proves nothing stays uncertain', () => {
  assert.equal(
    shown(reported(new Error('socket closed')))?.text,
    MONEY_COPY.noAnswer,
  );
});
