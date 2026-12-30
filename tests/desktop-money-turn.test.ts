import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import {
  BuyerSessionRequired,
  desktopBuyerFailure,
} from '@gyblos/desktop/buyer-error';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { MONEY_COPY } from '@gyblos/desktop/money-copy';
import { MONEY_TURN_ACTION, moneyTurn } from '@gyblos/desktop/money-turn';
import {
  NEVER_SENT_REASON,
  neverSentCopy,
  neverSentReasonOf,
} from '@gyblos/desktop/never-sent';
import { CHAT_ROLE, MESSAGE_STATE } from '@gyblos/desktop/ui-constants';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import {
  emptyX402,
  PaidSellerLimitError,
  parseX402Result,
  X402_ACTION,
} from '@gyblos/desktop/x402-model';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/payments/constants';

import { renderMarkup } from './support/desktop-markup';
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
function rendered(failureReason: Reported['failureReason']) {
  const ignore = () => {};
  return renderMarkup(
    FailedTurn({
      message: {
        id: 'answer',
        role: CHAT_ROLE.ASSISTANT,
        text: '',
        tools: [],
        model: { id: 'm', name: 'm', free: false },
        state: MESSAGE_STATE.FAILED,
        paymentMethod: PAYMENT_METHOD.USDC,
        sentAt: null,
        failureReason: failureReason ?? CHAT_FAILURE.INTERRUPTED,
      },
      separateDraft: false,
      onConnections: ignore,
      onSellers: ignore,
      onEdit: ignore,
      onSettings: ignore,
    }),
  );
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

void test('no question the buyer never sent is shown as an unknown charge', () => {
  const wires = [
    SESSION_CODES,
    BUYER_ROUTING_CODES,
    SELLER_SELECTION_CODES,
    PAID_BUYER_CODES,
    PAID_EXECUTION_CODES,
    FREE_EXECUTION_CODES,
    BUYER_KEY_CODES,
    PAYMENT_ERROR_CODES,
  ].flatMap((codes) => Object.values(codes).map((code) => ({ code })));
  const tooLong = {
    code: BUYER_API.CONTEXT_LENGTH_EXCEEDED,
    [BUYER_API.ERROR_CODE_FIELD]: FREE_EXECUTION_CODES.LIMIT,
  };
  for (const wire of [...wires, tooLong])
    for (const blocked of [false, true]) {
      const error = desktopBuyerFailure(
        { ...wire, [BUYER_API.NEVER_SENT_FIELD]: true },
        policy,
      );
      const label = wire.code + (blocked ? ' blocked' : '');
      const { failureReason } = reported(error, blocked);
      assert.notEqual(failureReason, undefined, label);
      assert.doesNotMatch(
        rendered(failureReason),
        /charge is unknown|know yet if it was charged/,
        label,
      );
    }
});

void test('a limit reached after sending keeps the charge unknown', () => {
  assert.match(
    rendered(
      reported(refusal(FREE_EXECUTION_CODES.LIMIT, false)).failureReason,
    ),
    /The final charge is unknown\./,
  );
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
        NEVER_SENT_REASON.REQUEST_REFUSED,
      );
});

void test('an error that proves nothing stays uncertain', () => {
  assert.equal(
    shown(reported(new Error('socket closed')))?.text,
    MONEY_COPY.noAnswer,
  );
});

void test('the turn of a question that was cut or could not be served, proven uncharged, says that, not that the seller declined it', () => {
  const failed = (code: string) =>
    rendered(
      reported(
        desktopBuyerFailure(
          {
            code,
            [BUYER_API.NEVER_SENT_FIELD]: false,
            [BUYER_API.UNCHARGED_FIELD]: true,
          },
          policy,
        ),
      ).failureReason,
    );
  const cut = failed(PAID_EXECUTION_CODES.INTERNAL);
  assert.match(
    cut,
    /The connection was cut before the seller answered\. You were not charged\. Send your message again\./,
  );
  assert.match(cut, /Edit question/);
  assert.doesNotMatch(cut, /declined|unknown|Check status|Billing/);
  const unserved = failed(PAID_EXECUTION_CODES.ENGINE);
  assert.match(
    unserved,
    /The seller can(?:&#x27;|')t serve this request\. You were not charged\./,
  );
  assert.match(unserved, /Edit question/);
  assert.doesNotMatch(unserved, /declined|unknown|Check status|Billing/);
  const declined = failed(SESSION_CODES.REQUEST_DECLINED);
  assert.match(
    declined,
    /The seller declined this question before charging you\./,
  );
  assert.match(declined, /Edit question/);
});

void test('a seller the network could not verify shows only its approved sentence, and the question can be sent again', () => {
  const failure = reported(
    desktopBuyerFailure(
      {
        code: SELLER_SELECTION_CODES.UNVERIFIED,
        [BUYER_API.NEVER_SENT_FIELD]: true,
        [BUYER_API.UNCHARGED_FIELD]: true,
      },
      policy,
    ),
  );
  assert.equal(failure.failureReason, NEVER_SENT_REASON.SELLER_UNVERIFIED);
  assert.deepEqual(shown(failure), {
    text: 'Gyblos could not verify this seller on the network. Nothing was sent or charged. Try again in a moment.',
    actions: [EDIT],
  });
  const page = rendered(failure.failureReason);
  assert.ok(
    page.includes('Nothing was sent or charged. Try again in a moment.<'),
  );
  assert.doesNotMatch(page, /No charge was made/u);
});
