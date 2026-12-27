import { MESSAGE_STATE, type ChatMessage } from '@gyblos/desktop/chat-state';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';

export const TURNS = 80;
export const LAST_TURN = TURNS - 1;
const ANSWER_PARAGRAPHS = 4;

export type CreateElement = (
  type: unknown,
  props: object | null,
  ...children: unknown[]
) => unknown;

function transcriptMessage(id: string): ChatMessage {
  return {
    id,
    role: CHAT_ROLE.USER,
    text: id,
    model: { id: 'model', name: 'Model', free: true },
    state: MESSAGE_STATE.COMPLETE,
    tools: [],
    paymentMethod: PAYMENT_METHOD.USDC,
    sentAt: null,
  };
}

export const transcriptMessages = Array.from(
  { length: TURNS * 2 },
  (_, index) => transcriptMessage(`message-${index}`),
);

function answerParagraphs(create: CreateElement, index: number) {
  return Array.from({ length: ANSWER_PARAGRAPHS }, (_, paragraph) =>
    create(
      'p',
      { key: paragraph },
      `Answer ${index} paragraph ${paragraph} keeps enough text to wrap across several lines in the transcript probe. The content stays ordinary.`,
    ),
  );
}

function iconButton(
  create: CreateElement,
  label: string,
  attribute: string,
  key: string,
  visible: boolean,
) {
  return create(
    'button',
    {
      'aria-label': label,
      className: 'ui-button ui-icon-button',
      key,
      type: 'button',
      ...(visible ? { [attribute]: 'true' } : {}),
    },
    '×',
  );
}

export function probeTurn(create: CreateElement, index: number) {
  const last = index === LAST_TURN;
  return create(
    'div',
    { className: 'chat-turn', 'data-turn': String(index), key: index },
    create(
      'article',
      { className: 'chat-user-message' },
      create(
        'div',
        { className: 'chat-user' },
        create('p', null, `Question ${index}`),
      ),
      create(
        'footer',
        { className: 'chat-user-actions' },
        iconButton(create, 'Copy message', 'data-focus-user', 'copy', last),
        iconButton(
          create,
          'Edit message',
          'data-focus-user-edit',
          'edit',
          false,
        ),
      ),
    ),
    create(
      'article',
      { className: 'chat-answer' },
      create(
        'div',
        { className: 'reply-text' },
        answerParagraphs(create, index),
      ),
      create(
        'div',
        { className: 'answer-actions' },
        iconButton(
          create,
          'Copy response',
          'data-focus-answer',
          'copy-answer',
          last,
        ),
      ),
    ),
  );
}
