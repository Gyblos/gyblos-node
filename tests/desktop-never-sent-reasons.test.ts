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

void test('a request that was not charged never says that it was not retried', () => {
  for (const code of [
    PAID_EXECUTION_CODES.ENGINE,
    PAID_EXECUTION_CODES.UNSUPPORTED,
    PAID_EXECUTION_CODES.INTERNAL,
    SESSION_CODES.REQUEST_DECLINED,
  ]) {
    const { error } = neverSentFailure(code, {
      [BUYER_API.NEVER_SENT_FIELD]: false,
      [BUYER_API.UNCHARGED_FIELD]: true,
    });
    assert.ok(error);
    assert.doesNotMatch(error, /not retried/u);
  }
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

void test('a seller paused for its bills says for how many minutes, also after the chat is saved', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const code = PAID_BUYER_CODES.SELLER_STOPPED;
  for (const [leftMs, minutes] of [
    [3_600_000, 60],
    [60_001, 2],
    [1, 1],
  ] as const) {
    const cooldownUntil = 1_000_000 + leftMs;
    const text = `Seller paused for ${minutes} min: its bills looked too high.`;
    const { failureReason } = neverSentFailure(code, {
      ...UNCHARGED,
      cooldownUntil,
    });
    assert.equal(neverSentCopy(failureReason), text);
    assert.equal(chatFailureReason(failureReason), failureReason);
    assert.equal(
      desktopBuyerFailure(
        { code, [BUYER_API.NEVER_SENT_FIELD]: true, cooldownUntil },
        policy,
      ).message,
      text,
    );
  }
  for (const cooldownUntil of [undefined, '3600000', Infinity, 9_000_000_000]) {
    const { failureReason } = neverSentFailure(code, { cooldownUntil });
    assert.equal(failureReason, NEVER_SENT_REASON.SELLER_UNAVAILABLE);
  }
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

const SAYS_NOTHING_OF_THE_MONEY = [
  'Buyer did not complete the request',
  'An API key reservation needs review. Desktop and connected tools are paused until its spending status is confirmed.',
  'The selected seller or channel is busy.',
  'The selected seller or terms changed. Refresh the listing before sending.',
  'The local buyer could not verify this seller. Review the listing and buyer settings.',
  'No free seller is available right now. Wait or choose another model.',
  'The seller is not available right now. Wait or choose another model.',
  "The request or response exceeded this seller's limits. Shorten the message or choose another model.",
  'The seller has reached its free allowance. Try another model or come back later.',
  'The seller did not finish in time. Shorten the message or choose another model.',
  'The seller could not continue the answer. Try another model or come back later.',
  'The answer was stopped. Any partial text is incomplete.',
  'The answer could not be verified. Check the seller connection before trying again.',
];
const SAYS_ONLY_THAT_IT_WAS_NOT_SENT = [
  'A spending reservation needs review. Both Desktop and delegated clients are paused. Check payment status in Desktop.',
  'Channel status could not be verified. Check payment status before sending.',
  'The selected seller or terms changed. Refresh the listing before sending.',
  'The seller declined this request before charging you. You can send another message using this channel.',
  'The seller quote expired before payment. Refresh the listing and send your message again.',
  'The app could not download or verify the files it needs to count tokens. Check your internet connection and try again. No payment was made.',
  'Not enough USDC to open a channel. Your message was not sent.',
  'This seller or model is not available for this request right now. Your message was not sent. Choose another seller or model.',
  'The payment could not be prepared. Your question was not sent or charged. Your deposit may already be in a channel.',
  'No seller fits your price limits right now. Your message was not sent. Choose another model or review your budget.',
  'The seller or this buyer is busy with another request. Your message was not sent. Wait a moment, then send it again.',
  'The request timed out before it was sent. Your message was not sent. Send it again.',
  'The request was refused before anything was charged. Your message was not sent. Edit the question and send it again.',
  'Paid sellers accept one user message per request. Your message was not sent. Edit the question or choose another seller.',
  'This message is too long for the seller. Your message was not sent. Shorten it or choose another model.',
  'The API key spend limit cannot cover this request. Your message was not sent. Review the key in API keys.',
  'The API key cannot send this request. Your message was not sent. Check the key in API keys.',
  'An earlier payment needs review first. Your message was not sent. Review it in Billing.',
  'To pay, unlock your wallet in Billing, Details, and keep the wallet the local buyer pays from active. If it still fails, restart the app. Your message was not sent.',
  'The local buyer could not complete this request, so nothing was sent. Restart the app, then send again.',
  'The request was stopped before it was sent. Your message was not sent.',
  'The seller has reached its free allowance. Your message was not sent. Try another model or come back later.',
  'This seller is not taking your questions right now. Your message was not sent. It will take them again within an hour. Until then, choose another seller.',
];
const undecided = (proof: object, decided: readonly string[]) =>
  CATALOG_CODES.map((code) => ({
    code,
    message: desktopBuyerFailure({ code, ...proof }, policy).message,
  })).filter(({ message }) => !decided.includes(message));

void test('no catalog code speaks of the money or of a question not sent when the buyer proved nothing', () => {
  for (const proof of [
    {},
    { [BUYER_API.NEVER_SENT_FIELD]: false },
    { [BUYER_API.UNCHARGED_FIELD]: 'true' },
  ])
    assert.deepEqual(undecided(proof, SAYS_NOTHING_OF_THE_MONEY), []);
});

void test('a question the buyer proved unsent adds nothing about a deposit, a limit or a channel that the buyer did not check', () => {
  assert.deepEqual(
    undecided(
      { [BUYER_API.NEVER_SENT_FIELD]: true },
      SAYS_ONLY_THAT_IT_WAS_NOT_SENT,
    ),
    [],
  );
});

void test('a question that may have been sent keeps its charge unknown for every code without proof', () => {
  const reasons = CATALOG_CODES.map((code) => {
    const failure: { failureReason?: string } = actionFailure(
      X402_ACTION.SEND,
      false,
      desktopBuyerFailure({ code }, policy),
    );
    return failure.failureReason;
  });
  assert.deepEqual(
    [...new Set(reasons)].sort(),
    [BUYER_KEY_CODES.REVIEW, FREE_EXECUTION_CODES.LIMIT, undefined].sort(),
  );
});

void test('what the buyer checked itself keeps its own sentence', () => {
  for (const [code, sentence] of [
    [
      SESSION_CODES.OPENING_RETURNED,
      'The deposit was refunded. Review the previous payment before authorizing a replacement.',
    ],
    [
      SESSION_CODES.OPENING_PENDING,
      'The network has not confirmed the channel deposit yet. Your message was not sent. Wait a moment, then check status before sending again.',
    ],
    [
      SESSION_CODES.CLOSED,
      'This payment channel has closed. Review its settlement before authorizing a replacement.',
    ],
    [
      SESSION_CODES.LIMIT,
      'The channel or spending limit cannot cover this message. Your message was not sent. Review the per-request maximum and channel deposit limits in the buyer profile.',
    ],
  ] as const)
    assert.equal(
      desktopBuyerFailure(
        { code, [BUYER_API.NEVER_SENT_FIELD]: true, ...UNCHARGED },
        policy,
      ).message,
      sentence,
    );
  assert.equal(
    desktopBuyerFailure(
      { code: SESSION_CODES.REQUEST_DECLINED, ...UNCHARGED },
      policy,
    ).message,
    'The seller declined this request before charging you. You can send another message using this channel.',
  );
});

for (const code of [
  BUYER_ROUTING_CODES.BUSY,
  BUYER_ROUTING_CODES.QUEUE_TIMEOUT,
  SESSION_CODES.LIMIT,
  SESSION_CODES.OPENING_ABSENT,
  SESSION_CODES.OPENING_PENDING,
  SESSION_CODES.OPENING_RETURNED,
  SESSION_CODES.UNAVAILABLE,
  PAID_EXECUTION_CODES.PEER,
  PAID_EXECUTION_CODES.TIMEOUT,
  PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
  FREE_BUYER_CODES.UNAVAILABLE,
  FREE_EXECUTION_CODES.LIMIT,
  SELLER_SELECTION_CODES.NO_CANDIDATES,
])
  void test(`a question that a seller refused without a charge and that ends as ${code} never leaves its charge in doubt`, () => {
    assert.equal(
      neverSentFailure(code, {
        [BUYER_API.NEVER_SENT_FIELD]: false,
        ...UNCHARGED,
      }).failureReason,
      CHAT_FAILURE.DECLINED,
    );
  });

void test('a deposit still pending never says that a question which may have left was not sent', () => {
  assert.doesNotMatch(
    desktopBuyerFailure(
      { code: SESSION_CODES.OPENING_PENDING, ...UNCHARGED },
      policy,
    ).message,
    /not been sent|not sent/,
  );
});

void test('a question that was cut or that the seller could not serve, proven uncharged, says that, not that the seller declined it', () => {
  const view = (code: string) => ({
    code,
    [BUYER_API.NEVER_SENT_FIELD]: false,
    ...UNCHARGED,
  });
  assert.equal(
    desktopBuyerFailure(view(PAID_EXECUTION_CODES.INTERNAL), policy).message,
    'The connection was cut before the seller answered. You were not charged. Send your message again.',
  );
  for (const code of [
    PAID_EXECUTION_CODES.ENGINE,
    PAID_EXECUTION_CODES.UNSUPPORTED,
  ])
    assert.equal(
      desktopBuyerFailure(view(code), policy).message,
      "The seller can't serve this request. You were not charged.",
    );
  assert.equal(
    desktopBuyerFailure(view(SESSION_CODES.REQUEST_DECLINED), policy).message,
    'The seller declined this request before charging you. You can send another message using this channel.',
  );
});
