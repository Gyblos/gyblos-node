import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import {
  parseChatArchive,
  projectChatArchive,
  restoreChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatController } from '@gyblos/desktop/chat-controller';
import {
  MESSAGE_STATE,
  responseDetailsAvailable,
} from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';
import {
  continueLimitDraft,
  continueLimitError,
  EXHAUSTED_COPY,
  EXHAUSTED_VIEW,
  exhaustedView,
  limitTurnView,
  replacementResendable,
  whenExhaustedSummary,
} from '@gyblos/desktop/when-exhausted';
import { emptyX402 } from '@gyblos/desktop/x402-model';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { model as archiveModel } from './support/chat-archive-fixture';
import { renderedText } from './support/desktop-markup';
import { ASK, CONTINUE, STOP } from './support/desktop-when-exhausted';

void test('Limits summarizes the choice read-only and points to Settings', () => {
  assert.equal(
    whenExhaustedSummary(CONTINUE),
    'Continue with the same seller, 5.00 USDC limit, managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      continueBudgetAtomic: '12500000',
      maxChannels: 5,
    }),
    'Continue with the same seller, 12.50 USDC limit, managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
      continueBudgetAtomic: null,
      maxChannels: 5,
    }),
    'Ask me, managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
      continueBudgetAtomic: null,
      maxChannels: 5,
    }),
    'Stop: only use my open channels, managed in Settings',
  );
  assert.equal(whenExhaustedSummary(undefined), undefined);
});

void test('no continue limit is never shown as an amount', () => {
  const settings = {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    continueBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
    maxChannels: 5,
  };
  assert.equal(
    whenExhaustedSummary(settings),
    'Continue with the same seller, managed in Settings',
  );
  assert.equal(continueLimitDraft(NO_SPENDING_CAP_ATOMIC), '');
  assert.equal(continueLimitDraft('5000000'), '5');
});

void test('a refused channel blames the continue limit only when there is one', () => {
  assert.deepEqual(limitTurnView('5000000', 'abcd…ef01'), {
    text: EXHAUSTED_COPY.continueLimit('5000000', 'abcd…ef01'),
    limited: true,
  });
  assert.deepEqual(limitTurnView(NO_SPENDING_CAP_ATOMIC, 'abcd…ef01'), {
    text: "A new channel can't open yet. Check again in a moment, or review your channels in Billing.",
    limited: false,
  });
  assert.deepEqual(limitTurnView(undefined, 'abcd…ef01'), {
    text: 'The continuation limit is reached. Raise it before authorizing another channel.',
    limited: true,
  });
});

void test('a continued answer and an exhausted-channel turn keep their seller across an archive round trip', () => {
  const chat = new ChatController('first', () => 123);
  chat.startPayment(
    'Continued question',
    archiveModel,
    'renewed',
    'a'.repeat(64),
  );
  chat.completePayment('first', 'renewed', 'Answer', archiveModel, undefined, {
    depositAtomic: '1000000',
    seller: 'abcd…ef01',
  });
  chat.startPayment(
    'Refused question',
    archiveModel,
    'refused',
    'a'.repeat(64),
  );
  chat.failPayment(
    'first',
    'refused',
    'synthetic',
    CHAT_FAILURE.CHANNEL_ASK,
    'abcd…ef01',
  );
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const messages = restoreChatArchive(archive).sessions[0]!.messages;
  assert.equal(messages[1]?.continuedDepositAtomic, '1000000');
  assert.equal(messages[1]?.seller, 'abcd…ef01');
  assert.equal(messages[3]?.failureReason, CHAT_FAILURE.CHANNEL_ASK);
  assert.equal(messages[3]?.seller, 'abcd…ef01');
  const [session] = archive.sessions;
  const replaced = (change: (message: object) => object) =>
    parseChatArchive({
      ...archive,
      sessions: [
        {
          ...session,
          messages: session!.messages.map((message, index) =>
            index === 1 ? change(message) : message,
          ),
        },
      ],
    });
  assert.equal(
    replaced((message) => ({ ...message, seller: 'Seller <b>' })),
    null,
  );
  assert.equal(
    replaced((message) => ({ ...message, continuedDepositAtomic: '0' })),
    null,
  );
  assert.equal(
    replaced((message) =>
      Object.fromEntries(
        Object.entries(message).filter(([key]) => key !== 'seller'),
      ),
    ),
    null,
  );
});

void test('the in-chat states use the approved copy and follow the current choice', () => {
  assert.equal(
    EXHAUSTED_COPY.continued('abcd…ef01', '1000000'),
    'Continued with a new 1.00 USDC channel with abcd…ef01.',
  );
  assert.equal(
    EXHAUSTED_COPY.continueLimit('5000000', 'abcd…ef01'),
    'Continue limit reached: your open channels already hold 5.00 USDC, so no new channel opens with abcd…ef01.',
  );
  assert.equal(
    EXHAUSTED_COPY.askReplacement('abcd…ef01', '1000000'),
    'Ask me is on. A new channel with abcd…ef01 for 1 USDC is needed to continue.',
  );
  assert.equal(
    EXHAUSTED_COPY.openChannel('abcd…ef01', '250000'),
    'Open a channel with abcd…ef01 for 0.25 USDC?',
  );
  assert.equal(
    EXHAUSTED_COPY.stopChannel,
    'Stop is on: no new channels open. Requests use only your open channels and stop when they run out.',
  );
  const { ASK: ask, STOP: stop, LIMIT: limit } = EXHAUSTED_VIEW;
  for (const [reason, settings, view] of [
    [CHAT_FAILURE.CHANNEL_ASK, ASK, ask],
    [CHAT_FAILURE.CHANNEL_STOP, STOP, stop],
    [CHAT_FAILURE.CONTINUE_LIMIT, CONTINUE, limit],
    [CHAT_FAILURE.CONTINUE_LIMIT, ASK, ask],
    [CHAT_FAILURE.CONTINUE_LIMIT, STOP, stop],
    [CHAT_FAILURE.CHANNEL_ASK, STOP, stop],
    [CHAT_FAILURE.CHANNEL_STOP, ASK, ask],
    [CHAT_FAILURE.CHANNEL_STOP, CONTINUE, ask],
    [CHAT_FAILURE.CHANNEL_ASK, undefined, ask],
    [CHAT_FAILURE.CHANNEL_STOP, undefined, stop],
    [CHAT_FAILURE.CONTINUE_LIMIT, undefined, limit],
    [CHAT_FAILURE.DECLINED, ASK, undefined],
    [undefined, ASK, undefined],
  ] as const)
    assert.equal(exhaustedView(reason, settings), view, String(reason));
});

void test('the exhausted-channel turns have no response details to open', () => {
  for (const failureReason of [
    CHAT_FAILURE.CHANNEL_ASK,
    CHAT_FAILURE.CHANNEL_STOP,
    CHAT_FAILURE.CONTINUE_LIMIT,
  ])
    assert.equal(responseDetailsAvailable({ failureReason }), false);
});

void test('the continue limit is empty or a USDC amount that covers one channel deposit', () => {
  assert.equal(continueLimitError('5', '1000000'), '');
  assert.equal(continueLimitError('1', '1000000'), '');
  assert.equal(continueLimitError('0.5', '1000000'), 'Enter at least 1 USDC.');
  assert.equal(continueLimitError('0', '250000'), 'Enter at least 0.25 USDC.');
  assert.equal(continueLimitError('', '1000000'), '');
  for (const value of [' ', 'abc', '-1'])
    assert.equal(
      continueLimitError(value, '1000000'),
      'Enter a valid USDC amount.',
    );
});

void test('Open a channel resends only the latest refused question to the same model choice', () => {
  const model = { ...archiveModel, offerId: 'offer-a' };
  const turn = {
    latest: true,
    question: 'Why?',
    draft: 'Why?',
    turnModel: model,
    composerModel: { ...model },
  };
  assert.equal(replacementResendable(turn), true);
  assert.equal(replacementResendable({ ...turn, latest: false }), false);
  assert.equal(replacementResendable({ ...turn, draft: 'Other' }), false);
  assert.equal(replacementResendable({ ...turn, draft: '' }), false);
  assert.equal(replacementResendable({ ...turn, question: undefined }), false);
  assert.equal(
    replacementResendable({
      ...turn,
      composerModel: { ...model, offerId: 'offer-b' },
    }),
    false,
  );
  assert.equal(
    replacementResendable({
      ...turn,
      composerModel: { ...model, offerId: undefined, automatic: true },
    }),
    false,
  );
});

void test('a refused channel offers to raise the continue limit only when there is one', () => {
  const ignore = () => {};
  const shown = (continueBudgetAtomic: string) =>
    renderedText(FailedTurn, {
      message: {
        id: 'answer',
        role: CHAT_ROLE.ASSISTANT,
        text: '',
        tools: [],
        model: { id: 'm', name: 'm', free: false },
        state: MESSAGE_STATE.FAILED,
        paymentMethod: PAYMENT_METHOD.USDC,
        sentAt: null,
        failureReason: CHAT_FAILURE.CONTINUE_LIMIT,
      },
      buyer: {
        state: {
          summary: emptyX402(),
          policy: null,
          channels: { ...CONTINUE, continueBudgetAtomic },
        },
        busy: false,
        settled: true,
        run: () => Promise.reject(new Error('unused')),
        stop: () => Promise.reject(new Error('unused')),
        flush: ignore,
        refresh: () => Promise.resolve(true),
      },
      separateDraft: false,
      onCheckChannels: ignore,
      onConnections: ignore,
      onSellers: ignore,
      onEdit: ignore,
      onSettings: ignore,
    });
  const limited = shown('5000000');
  assert.ok(limited.includes('Raise limit'));
  assert.ok(!limited.includes('Check channels'));
  const unlimited = shown(NO_SPENDING_CAP_ATOMIC);
  assert.ok(unlimited.includes('Check channels'));
  assert.ok(!unlimited.includes('Raise limit'));
});
