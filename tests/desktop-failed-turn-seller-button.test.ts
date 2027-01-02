import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';

import { renderedText } from './support/desktop-markup';

type TurnProps = Parameters<typeof FailedTurn>[0];

function shown(failureReason: TurnProps['message']['failureReason']) {
  const ignore = () => {};
  return renderedText(FailedTurn, {
    message: {
      id: 'answer',
      role: CHAT_ROLE.ASSISTANT,
      text: '',
      tools: [],
      model: { id: 'm', name: 'm', free: false },
      state: MESSAGE_STATE.FAILED,
      paymentMethod: PAYMENT_METHOD.USDC,
      sentAt: null,
      failureReason,
    },
    separateDraft: false,
    onConnections: ignore,
    onSellers: ignore,
    onEdit: ignore,
    onSettings: ignore,
  });
}

void test('a seller that cannot open a channel offers other sellers instead of editing the question', () => {
  const refused = shown(NEVER_SENT_REASON.FEE_PAYER_RENT);
  assert.ok(refused.includes('Review sellers'));
  assert.ok(!refused.includes('Edit question'));
});

void test('a question the seller declined can be edited', () => {
  const declined = shown(CHAT_FAILURE.DECLINED);
  assert.ok(declined.includes('Edit question'));
  assert.ok(!declined.includes('Review sellers'));
});
