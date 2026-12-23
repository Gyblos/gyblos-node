import { CHAT_FAILURE } from '@gyblos/desktop/chat-archive-model';
import type { ChatController } from '@gyblos/desktop/chat-controller';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import {
  RESPONSE_COST_KIND,
  RESPONSE_COST_UNIT,
} from '@gyblos/desktop/response-metrics';
import type { X402Result } from '@gyblos/desktop/x402-model';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { PREVIEW_CONTINUED_TURN, PREVIEW_FAILURE } from './constants';
import { PREVIEW_ANSWER, PREVIEW_MARKDOWN } from './markdown-sample';
import { PREVIEW_MONEY_FAILURES } from './money-messages';
import {
  pollPreviewUntil,
  PREVIEW_THINKING_COST,
  PREVIEW_THINKING_DURATION_MS,
  PREVIEW_THINKING_MODEL,
  PREVIEW_THINKING_TEXT,
  setPreviewThinking,
  startLivePreviewThinking,
} from './thinking';

const AGE_DAYS: Record<number, number> = {
  0: 4,
  1: 1,
  3: 2,
  4: 3,
  5: 5,
  6: 8,
  7: 12,
  8: 20,
};
const SEED_INDEX = { PINNED: 0, UNREAD: 2 } as const;

export const previewChatAgeDays = (index: number) => AGE_DAYS[index] ?? 0;

export function previewChatSeed(seeded: readonly string[]) {
  return {
    ages: Object.fromEntries(
      seeded.map((id, index) => [id, previewChatAgeDays(index)]),
    ),
    pinned: seeded.filter((_, index) => index === SEED_INDEX.PINNED),
    unread: seeded.filter((_, index) => index === SEED_INDEX.UNREAD),
  };
}

export const sharedReviewFailure = {
  error: 'The buyer requires a spending review.',
  failureReason: BUYER_KEY_CODES.REVIEW,
} satisfies Pick<X402Result, 'error' | 'failureReason'>;

export function seedFailedTurn(
  chat: ChatController,
  model: Parameters<ChatController['startPayment']>[1],
  sessionId: string,
  example: string | null,
) {
  const freeLimit =
    example === PREVIEW_FAILURE.PARTIAL_LIMIT ||
    example === PREVIEW_FAILURE.EMPTY_LIMIT;
  const failures = new Map<string, X402Result['failureReason']>([
    [PREVIEW_FAILURE.INTERRUPTED, undefined],
    [PREVIEW_FAILURE.CLOSED, SESSION_CODES.CLOSED],
    [PREVIEW_FAILURE.BINDING, SESSION_CODES.BINDING],
    [PREVIEW_FAILURE.PRICE_CHANGED, SESSION_CODES.PRICE_CHANGED],
    [PREVIEW_FAILURE.PARTIAL_LIMIT, CHAT_FAILURE.FREE_LIMIT],
    [PREVIEW_FAILURE.EMPTY_LIMIT, CHAT_FAILURE.FREE_LIMIT],
    [PREVIEW_FAILURE.SHARED_UNSENT, CHAT_FAILURE.KEY_REVIEW_NOT_SENT],
    [PREVIEW_FAILURE.SHARED, sharedReviewFailure.failureReason],
    [PREVIEW_FAILURE.EXPIRED, PAID_EXECUTION_CODES.EXPIRED],
    [PREVIEW_FAILURE.DECLINED, SESSION_CODES.REQUEST_DECLINED],
    [PREVIEW_FAILURE.STOP, SESSION_CODES.REQUEST_DECLINED],
    [PREVIEW_FAILURE.SHORT_WALLET, PAID_EXECUTION_CODES.PEER],
    [PREVIEW_FAILURE.CONTINUE_LIMIT, SESSION_CODES.REPLACEMENT_REQUIRED],
    [PREVIEW_FAILURE.STOP_CURRENT_CHANNEL, SESSION_CODES.REPLACEMENT_REQUIRED],
    ...PREVIEW_MONEY_FAILURES,
  ]);
  if (!example || !failures.has(example)) return false;
  const id = 'interrupted-turn';
  const origin = chat.startPayment(
    'How do I read a file in TypeScript?',
    { ...model, free: freeLimit },
    id,
    sessionId,
  );
  if (origin) {
    if (
      example === PREVIEW_FAILURE.SHARED ||
      example === PREVIEW_FAILURE.INTERRUPTED ||
      example === PREVIEW_FAILURE.PARTIAL_LIMIT
    )
      chat.appendBuyer(
        origin,
        id,
        'Read the file with:\n\n```ts\nconst text =',
      );
    chat.setDraft('How should I handle an empty file?');
    const failure = failures.get(example);
    if (failure) chat.failPayment(origin, id, '', failure);
  }
  return true;
}

export function seedContinuedTurn(
  chat: ChatController,
  model: Parameters<ChatController['startPayment']>[1],
  sessionId: string,
  example: string | null,
) {
  if (example !== PREVIEW_FAILURE.CONTINUED) return false;
  const id = PREVIEW_CONTINUED_TURN.ID;
  const conversation = chat.getSnapshot().activeId;
  if (
    !chat.startPayment(
      'Write a haiku about payment channels.',
      model,
      id,
      sessionId,
    )
  )
    return false;
  chat.completePayment(
    conversation,
    id,
    'Channels open and close,\na deposit keeps the stream,\nwords arrive like rain.',
    model,
    {
      inputTokens: 42,
      outputTokens: 64,
      firstTokenMs: null,
      generationMs: null,
      responseMs: 1240,
      cost: {
        amount: '0',
        unit: RESPONSE_COST_UNIT.USDC,
        kind: RESPONSE_COST_KIND.SETTLED,
      },
    },
  );
  return true;
}

const MARKDOWN_ANSWERS = new Map<string, { text: string; streaming: boolean }>([
  [
    PREVIEW_ANSWER.MARKDOWN,
    { text: PREVIEW_MARKDOWN.SAMPLE, streaming: false },
  ],
  [
    PREVIEW_ANSWER.STREAMING_CODE,
    { text: PREVIEW_MARKDOWN.STREAMING_CODE, streaming: true },
  ],
  [
    PREVIEW_ANSWER.STREAMING_TABLE,
    { text: PREVIEW_MARKDOWN.STREAMING_TABLE, streaming: true },
  ],
]);

export function seedMarkdownAnswer(
  chat: ChatController,
  model: Parameters<ChatController['startPayment']>[1],
  sessionId: string,
  example: string | null,
) {
  const answer = example ? MARKDOWN_ANSWERS.get(example) : undefined;
  if (!answer) return false;
  const id = 'markdown-answer';
  const conversation = chat.getSnapshot().activeId;
  const origin = chat.startPayment(
    'Explain the setup steps and show a Python example.',
    model,
    id,
    sessionId,
  );
  if (!origin) return false;
  if (answer.streaming) chat.appendBuyer(origin, id, answer.text);
  else
    chat.completePayment(conversation, id, answer.text, model, {
      inputTokens: 58,
      outputTokens: 212,
      firstTokenMs: null,
      generationMs: null,
      responseMs: 2310,
      cost: {
        amount: '0',
        unit: RESPONSE_COST_UNIT.USDC,
        kind: RESPONSE_COST_KIND.SETTLED,
      },
    });
  return true;
}

const LIVE_POLL_MS = 50;
const LIVE_POLL_LIMIT = 200;
const LIVE_ELAPSED_MS = 7000;
declare global {
  interface Window {
    previewChatController?: ChatController;
  }
}
const THINKING_SHAPE = {
  SHORT: {
    reasoningTokens: 1240,
    outputTokens: 1550,
    responseMs: 14100,
    amount: PREVIEW_THINKING_COST.SHORT,
  },
  LONG: {
    reasoningTokens: 3120,
    outputTokens: 3730,
    responseMs: 41200,
    amount: PREVIEW_THINKING_COST.LONG,
  },
} as const;

export function seedThinkingAnswer(
  chat: ChatController,
  sessionId: string,
  example: string | null,
) {
  const streaming = example === PREVIEW_ANSWER.THINKING_STREAMING;
  const long = example === PREVIEW_ANSWER.THINKING_LONG;
  if (!streaming && !long && example !== PREVIEW_ANSWER.THINKING_DONE)
    return false;
  const id = 'thinking-answer';
  const messageId = `${id}-assistant`;
  if (streaming) {
    const activeId = chat.getSnapshot().activeId;
    pollPreviewUntil(
      () => window.previewChatController?.getSnapshot().activeId === activeId,
      () => {
        const app = window.previewChatController;
        if (
          app?.startPayment(
            PREVIEW_THINKING_TEXT.PROMPT,
            PREVIEW_THINKING_MODEL,
            id,
            sessionId,
          )
        )
          startLivePreviewThinking(
            messageId,
            PREVIEW_THINKING_TEXT.LONG,
            LIVE_ELAPSED_MS,
          );
      },
      LIVE_POLL_MS,
      LIVE_POLL_LIMIT,
    );
    return true;
  }
  const conversation = chat.getSnapshot().activeId;
  if (
    !chat.startPayment(
      PREVIEW_THINKING_TEXT.PROMPT,
      PREVIEW_THINKING_MODEL,
      id,
      sessionId,
    )
  )
    return false;
  const shape = long ? THINKING_SHAPE.LONG : THINKING_SHAPE.SHORT;
  setPreviewThinking(messageId, {
    live: false,
    startedAt: performance.now(),
    durationMs: long
      ? PREVIEW_THINKING_DURATION_MS.LONG
      : PREVIEW_THINKING_DURATION_MS.SHORT,
    text: long ? PREVIEW_THINKING_TEXT.LONG : PREVIEW_THINKING_TEXT.SHORT,
    reasoningTokens: shape.reasoningTokens,
  });
  chat.completePayment(
    conversation,
    id,
    long
      ? PREVIEW_THINKING_TEXT.LONG_ANSWER
      : PREVIEW_THINKING_TEXT.SHORT_ANSWER,
    PREVIEW_THINKING_MODEL,
    {
      inputTokens: 812,
      outputTokens: shape.outputTokens,
      firstTokenMs: null,
      generationMs: null,
      responseMs: shape.responseMs,
      cost: {
        amount: shape.amount,
        unit: RESPONSE_COST_UNIT.USDC,
        kind: RESPONSE_COST_KIND.SETTLED,
      },
    },
  );
  return true;
}

export function previewChatTitles(tenChats: boolean) {
  const titles = [
    'Product launch plan',
    'Explain vector search',
    'Research assistant',
  ];
  if (tenChats)
    titles.push(
      'Review API changes',
      'Plan the onboarding flow',
      'Compare model outputs',
      'Summarize meeting notes',
      'Explore search ranking',
      'Outline a release checklist',
    );
  return titles;
}

export function exampleAnswer(model: string) {
  return [
    '## Try a chat request',
    'In **Connect agents**, copy the Base URL and create an API key. Send this example to `/chat/completions` using your configured client.',
    '```json',
    JSON.stringify(
      { model, messages: [{ role: 'user', content: 'Hello' }] },
      null,
      2,
    ),
    '```',
    'Check **Usage** for tokens and **Billing** for charges.',
  ].join('\n');
}
