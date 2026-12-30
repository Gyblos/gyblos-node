import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import {
  CHAT_FAILURE,
  chatFailureReason,
  PAYMENT_METHOD,
} from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { MONEY_COPY } from '@gyblos/desktop/money-copy';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import { CHAT_ROLE, MESSAGE_STATE } from '@gyblos/desktop/ui-constants';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';

import { renderedText } from './support/desktop-markup';
import { policy } from './support/desktop-stream';

const SPENT =
  'The seller has reached its free allowance. Try another model or come back later.';
const INTERRUPTED =
  'The free response was interrupted. Any text shown is incomplete.';

function shown(code: string, free = true) {
  const { failureReason } = actionFailure(
    X402_ACTION.SEND,
    false,
    desktopBuyerFailure(
      { code, [BUYER_API.NEVER_SENT_FIELD]: false },
      { ...policy, maxAtomic: '0' },
    ),
  );
  const ignore = () => {};
  return renderedText(FailedTurn, {
    message: {
      id: 'answer',
      role: CHAT_ROLE.ASSISTANT,
      text: '',
      tools: [],
      model: { id: 'm', name: 'm', free },
      state: MESSAGE_STATE.FAILED,
      paymentMethod: PAYMENT_METHOD.USDC,
      sentAt: null,
      failureReason:
        chatFailureReason(failureReason) ?? CHAT_FAILURE.INTERRUPTED,
    },
    separateDraft: false,
    onConnections: ignore,
    onSellers: ignore,
    onEdit: ignore,
    onSettings: ignore,
  });
}

void test('a seller out of free answers is not shown as an interrupted answer', () => {
  for (const code of [
    FREE_EXECUTION_CODES.DAILY_CAP,
    FREE_EXECUTION_CODES.BUYER_CAP,
  ])
    assert.deepEqual(shown(code), [SPENT, 'Edit question'], code);
});

void test('a paid question refused with those codes keeps its charge unknown', () => {
  for (const code of [
    FREE_EXECUTION_CODES.DAILY_CAP,
    FREE_EXECUTION_CODES.BUYER_CAP,
  ])
    assert.equal(shown(code, false)[0], MONEY_COPY.noAnswer, code);
});

void test('a free answer that was cut is still shown as interrupted', () => {
  assert.deepEqual(shown(FREE_EXECUTION_CODES.CANCELLED), [
    INTERRUPTED,
    'Edit question',
  ]);
});

void test('a model with no listing or offer is said in words, not as a report code', () => {
  for (const code of [FREE_BUYER_CODES.MODEL, FREE_BUYER_CODES.UNAVAILABLE]) {
    const { failureReason } = actionFailure(
      X402_ACTION.SEND,
      false,
      desktopBuyerFailure({ code, [BUYER_API.NEVER_SENT_FIELD]: true }, policy),
    );
    assert.equal(failureReason, NEVER_SENT_REASON.SELLER_UNAVAILABLE, code);
  }
});
