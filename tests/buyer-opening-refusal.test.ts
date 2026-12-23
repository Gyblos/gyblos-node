import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { replyError } from '@gyblos/buyer/chat-errors';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import {
  DeclinedChannelRequest,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import {
  UnsentChannelRequestError,
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { UnsentChannelLimitError } from '@gyblos/node/session-policy';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/payments/constants';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { policy } from './support/desktop-stream';

void test('a seller refused before any deposit reports its own code as never sent, with a reason to pick another seller', () => {
  const view = classifyPaidError(
    new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT),
  );
  assert.equal(view?.code, SESSION_CODES.FEE_PAYER_RENT);
  assert.equal(view?.neverSent, true);
  assert.match(view?.detail ?? '', /No funds moved.*another seller/);
});

async function answered(refusal: Error) {
  const server = createServer((_request, response) =>
    replyError(response, refusal, classifyPaidError),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}`);
    const body: unknown = await response.json();
    assert.ok(body && typeof body === 'object' && 'error' in body);
    return body.error;
  } finally {
    server.close();
  }
}

async function shownReason(refusal: Error, proven: boolean) {
  const error = await answered(refusal);
  assert.ok(error && typeof error === 'object');
  assert.equal('gyblos_uncharged' in error, proven);
  const failure: { error?: string; failureReason?: string } = actionFailure(
    X402_ACTION.SEND,
    false,
    desktopBuyerFailure(error, policy),
  );
  return failure.failureReason;
}

void test('the answer says that nothing was charged only when the buyer proved it', async () => {
  for (const proven of [true, false])
    assert.equal(
      await shownReason(
        new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT, false, proven),
        proven,
      ),
      proven
        ? NEVER_SENT_REASON.FEE_PAYER_RENT
        : NEVER_SENT_REASON.SELLER_UNAVAILABLE,
    );
});

void test('a deposit the buyer proved absent is the only one said to have moved no funds', async () => {
  assert.equal(
    await shownReason(
      new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT),
      true,
    ),
    NEVER_SENT_REASON.DEPOSIT_ABSENT,
  );
  const said = new BatchChannelError(SESSION_CODES.OPENING_ABSENT, true);
  for (const refusal of [
    new UnsentLongRequestError('seller', said),
    new UnsentChannelRequestError('seller', said),
  ])
    assert.equal(
      await shownReason(refusal, false),
      NEVER_SENT_REASON.SELLER_UNAVAILABLE,
    );
});

void test('an opening the buyer still sees waiting for the network keeps its own reason', async () => {
  assert.equal(
    await shownReason(
      new UnsentOpeningError(SESSION_CODES.OPENING_PENDING),
      true,
    ),
    NEVER_SENT_REASON.DEPOSIT_PENDING,
  );
});

void test('no code that a seller sends carries the mark of a check by the buyer', async () => {
  for (const code of [
    ...Object.values(SESSION_CODES),
    ...Object.values(PAID_EXECUTION_CODES),
  ]) {
    const said = new BatchClientError(code, true, true);
    for (const refusal of [
      said,
      new UnsentLongRequestError('seller', said),
      new UnsentChannelRequestError('seller', said),
    ]) {
      const view = classifyPaidError(refusal);
      assert.equal(view?.uncharged, undefined, code);
    }
  }
});

void test('what the buyer established itself carries the mark', () => {
  for (const refusal of [
    new DeclinedChannelRequest('seller'),
    new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED),
    new UnsentSellerChoiceError(SESSION_CODES.REPLACEMENT_REQUIRED),
    new UnsentChannelLimitError('seller'),
    new UnsentSessionPreflightError(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED),
    new UnsentSessionPreflightError(SESSION_CODES.LIMIT),
    new PaymentError(PAYMENT_ERROR_CODES.JOURNAL_UNAVAILABLE),
    new UnsentChannelRequestError(
      'seller',
      new PaymentSessionError(SESSION_CODES.CLOSED),
    ),
  ])
    assert.equal(classifyPaidError(refusal)?.uncharged, true, refusal.message);
});

void test('a deposit still on its way keeps its reason when the question gave up waiting for it', async () => {
  for (const [opening, proven, reason] of [
    [
      new UnsentOpeningError(SESSION_CODES.OPENING_PENDING),
      true,
      NEVER_SENT_REASON.DEPOSIT_PENDING,
    ],
    [
      new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT, false, false),
      false,
      NEVER_SENT_REASON.SELLER_UNAVAILABLE,
    ],
  ] as const)
    assert.equal(
      await shownReason(
        new UnsentChannelRequestError('seller', opening),
        proven,
      ),
      reason,
    );
});
