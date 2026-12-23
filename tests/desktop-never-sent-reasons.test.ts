import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { CHAT_FAILURE, chatFailureReason } from '@gyblos/desktop/constants';
import {
  NEVER_SENT_REASON,
  neverSentCopy,
  NOT_SENT_REFERENCE,
  NOT_SENT_TEXT,
} from '@gyblos/desktop/never-sent';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/payments/constants';

import { policy } from './support/desktop-stream';

const CATALOG_CODES: readonly string[] = [
  ...Object.values(SESSION_CODES),
  ...Object.values(BUYER_ROUTING_CODES),
  ...Object.values(SELLER_SELECTION_CODES),
  ...Object.values(PAID_BUYER_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
  ...Object.values(FREE_EXECUTION_CODES),
  ...Object.values(BUYER_KEY_CODES),
  ...Object.values(PAYMENT_ERROR_CODES),
  BUYER_API.TOKENIZER_UNAVAILABLE,
  BUYER_API.CONTEXT_LENGTH_EXCEEDED,
];

const UNCHARGED = { [BUYER_API.UNCHARGED_FIELD]: true };
function neverSentFailure(
  code: unknown,
  proof = {},
): {
  error?: string;
  failureReason?: string;
} {
  return actionFailure(
    X402_ACTION.SEND,
    false,
    desktopBuyerFailure(
      { code, [BUYER_API.NEVER_SENT_FIELD]: true, ...proof },
      policy,
    ),
  );
}

void test('every never-sent catalog code gets a specific reason, not the generic one', () => {
  const generic = CATALOG_CODES.filter(
    (code) => neverSentFailure(code).failureReason === CHAT_FAILURE.NOT_SENT,
  );
  assert.deepEqual(generic, []);
});

void test('every never-sent catalog code is a reason, not an unrelated error', () => {
  const unreasoned = CATALOG_CODES.filter(
    (code) => neverSentFailure(code).failureReason === undefined,
  );
  assert.deepEqual(unreasoned, []);
});

void test('free buyer never-sent codes stay on the static reference and never show remote text', () => {
  for (const code of Object.values(FREE_BUYER_CODES)) {
    const failure = neverSentFailure(code);
    assert.equal(failure.failureReason, CHAT_FAILURE.NOT_SENT, code);
    assert.doesNotMatch(JSON.stringify(failure), /REMOTE|<b>/, code);
  }
});

void test('a fee payer that cannot pay rent is shown as its own never-sent reason', () => {
  const failure = neverSentFailure(SESSION_CODES.FEE_PAYER_RENT, UNCHARGED);
  assert.equal(failure.failureReason, NEVER_SENT_REASON.FEE_PAYER_RENT);
});

void test('a code outside the catalogs shows the static not-sent reason and never the remote text', () => {
  const remote = 'REMOTE <b>text</b> from the seller';
  const failure = neverSentFailure(remote);
  assert.equal(failure.failureReason, CHAT_FAILURE.NOT_SENT);
  assert.doesNotMatch(JSON.stringify(failure), /REMOTE|<b>/);
});

void test('a remote code that is not marked never sent keeps the interrupted path', () => {
  const failure: { error?: string; failureReason?: string } = actionFailure(
    X402_ACTION.SEND,
    false,
    desktopBuyerFailure({ code: SESSION_CODES.OPENING_PENDING }, policy),
  );
  assert.equal(failure.failureReason, undefined);
});

void test('the payer lock keeps its wallet reason, not the generic one', () => {
  const failure = neverSentFailure(PAID_BUYER_CODES.PAYER_LOCKED);
  assert.notEqual(failure.failureReason, CHAT_FAILURE.NOT_SENT);
  assert.notEqual(failure.failureReason, undefined);
});

void test('the key spend limit and the expired quote keep their reasons', () => {
  assert.notEqual(
    neverSentFailure(BUYER_KEY_CODES.LIMIT).failureReason,
    CHAT_FAILURE.NOT_SENT,
  );
  assert.equal(
    neverSentFailure(PAID_EXECUTION_CODES.EXPIRED).failureReason,
    CHAT_FAILURE.QUOTE_EXPIRED,
  );
});

void test('every mapped never-sent reason has specific copy', () => {
  for (const code of CATALOG_CODES) {
    const copy = neverSentCopy(neverSentFailure(code).failureReason);
    if (!copy) continue;
    assert.notEqual(copy, NOT_SENT_TEXT, code);
  }
});

void test('the unmapped reference is static and reportable', () => {
  assert.match(NOT_SENT_TEXT, new RegExp(NOT_SENT_REFERENCE));
  assert.doesNotMatch(NOT_SENT_TEXT, /REMOTE|<b>/);
});

void test('a never-sent reason survives the chat archive round trip', () => {
  for (const code of CATALOG_CODES) {
    const reason = neverSentFailure(code).failureReason;
    if (!neverSentCopy(reason)) continue;
    assert.equal(chatFailureReason(reason), reason, code);
  }
});

void test('an absent or failed channel deposit is described as not gone through, with no funds moved', () => {
  const text = neverSentCopy(
    neverSentFailure(SESSION_CODES.OPENING_ABSENT, UNCHARGED).failureReason,
  );
  assert.match(text ?? '', /did not go through, so no funds moved/);
  assert.doesNotMatch(text ?? '', /did not reach the chain/);
});

void test('the explanation for an absent or failed channel deposit does not claim it never reached the chain', () => {
  const message = desktopBuyerFailure(
    { code: SESSION_CODES.OPENING_ABSENT, ...UNCHARGED },
    policy,
  ).message;
  assert.match(message, /did not go through, so no funds moved/);
  assert.doesNotMatch(message, /did not reach the chain/);
});

void test('a seller without enough SOL for a channel is told so in plain words, with no funds moved', () => {
  const text = neverSentCopy(
    neverSentFailure(SESSION_CODES.FEE_PAYER_RENT, UNCHARGED).failureReason,
  );
  assert.equal(
    text,
    'This seller does not have enough SOL to open a payment channel. This is not a problem with your wallet, and no funds moved. Choose another seller.',
  );
  assert.doesNotMatch(text ?? '', /fee payer|network rent/i);
});

void test('an opening refusal that the buyer did not check on chain never says that no funds moved', () => {
  for (const code of [
    SESSION_CODES.FEE_PAYER_RENT,
    SESSION_CODES.OPENING_ABSENT,
  ])
    for (const proof of [{}, { [BUYER_API.UNCHARGED_FIELD]: false }]) {
      const failure = neverSentFailure(code, proof);
      assert.equal(
        neverSentCopy(failure.failureReason),
        'This seller or model is not available for this request right now. Your message was not sent. Choose another seller or model.',
      );
      assert.doesNotMatch(JSON.stringify(failure), /funds moved/);
      assert.doesNotMatch(
        desktopBuyerFailure({ code, ...proof }, policy).message,
        /funds moved/,
      );
    }
});
