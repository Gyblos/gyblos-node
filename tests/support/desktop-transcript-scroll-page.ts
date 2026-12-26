import { MESSAGE_STATE, type ChatMessage } from '@gyblos/desktop/chat-state';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';
import { useChatScroller } from '@gyblos/desktop/use-chat-scroller';

import { TRANSCRIPT_SCROLL_RESULT_ID } from './desktop-transcript-scroll-case';

const TURNS = 80;
const LAST_TURN = TURNS - 1;
const ANSWER_PARAGRAPHS = 4;

type CreateElement = (
  type: unknown,
  props: object | null,
  ...children: unknown[]
) => unknown;
type ReactPorts = {
  createElement: CreateElement;
  createRoot(root: HTMLElement): { render(element: unknown): void };
  flushSync(work: () => void): void;
};

function message(id: string): ChatMessage {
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

const messages = Array.from({ length: TURNS * 2 }, (_, index) =>
  message(`message-${index}`),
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

function probeTurn(create: CreateElement, index: number) {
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

function probeScroller() {
  const element = document.querySelector('.conversation');
  if (!(element instanceof HTMLElement)) throw new Error('missing scroller');
  return element;
}

function focusMetrics(selector: string) {
  const button = document.querySelector(selector);
  if (!(button instanceof HTMLElement)) throw new Error('missing focus target');
  button.focus();
  const turn = button.closest('.chat-turn');
  if (!(turn instanceof HTMLElement)) throw new Error('missing turn');
  const transcript = document.querySelector('.chat-transcript');
  if (!(transcript instanceof HTMLElement))
    throw new Error('missing transcript');
  const style = getComputedStyle(button);
  const transcriptStyle = getComputedStyle(transcript);
  const allowance =
    Number.parseFloat(style.outlineWidth) +
    Number.parseFloat(style.outlineOffset);
  const buttonRect = button.getBoundingClientRect();
  const turnRect = turn.getBoundingClientRect();
  const transcriptRect = transcript.getBoundingClientRect();
  const userMessage = turn.querySelector('.chat-user-message');
  if (!(userMessage instanceof HTMLElement))
    throw new Error('missing user message');
  const transcriptContentRight =
    transcriptRect.right - Number.parseFloat(transcriptStyle.paddingRight);
  return {
    allowance,
    bottomSlack: turnRect.bottom - (buttonRect.bottom + allowance),
    focusVisible: button.matches(':focus-visible'),
    leftSlack: buttonRect.left - allowance - turnRect.left,
    rightSlack: turnRect.right - (buttonRect.right + allowance),
    userRightDelta:
      transcriptContentRight - userMessage.getBoundingClientRect().right,
  };
}

function spacingMetrics() {
  const transcript = document.querySelector('.chat-transcript');
  if (!(transcript instanceof HTMLElement))
    throw new Error('missing transcript');
  const previousAnswer = document.querySelector(
    `[data-turn="${LAST_TURN - 1}"] > .chat-answer`,
  );
  if (!(previousAnswer instanceof HTMLElement))
    throw new Error('missing previous answer');
  const lastUser = document.querySelector(
    `[data-turn="${LAST_TURN}"] > .chat-user-message`,
  );
  if (!(lastUser instanceof HTMLElement)) throw new Error('missing last user');
  const lastAnswer = document.querySelector(
    `[data-turn="${LAST_TURN}"] > .chat-answer`,
  );
  if (!(lastAnswer instanceof HTMLElement))
    throw new Error('missing last answer');
  const transcriptStyle = getComputedStyle(transcript);
  const transcriptRect = transcript.getBoundingClientRect();
  const contentTop =
    transcriptRect.top + Number.parseFloat(transcriptStyle.paddingTop);
  const contentLeft =
    transcriptRect.left + Number.parseFloat(transcriptStyle.paddingLeft);
  const contentBottom =
    transcriptRect.bottom - Number.parseFloat(transcriptStyle.paddingBottom);
  return {
    answerLeftDelta: lastAnswer.getBoundingClientRect().left - contentLeft,
    interTurnGap:
      lastUser.getBoundingClientRect().top -
      previousAnswer.getBoundingClientRect().bottom,
    lastAnswerBottomDelta:
      contentBottom - lastAnswer.getBoundingClientRect().bottom,
  };
}

function firstUserTopDelta() {
  const transcript = document.querySelector('.chat-transcript');
  if (!(transcript instanceof HTMLElement))
    throw new Error('missing transcript');
  const firstUser = document.querySelector(
    '[data-turn="0"] > .chat-user-message',
  );
  if (!(firstUser instanceof HTMLElement))
    throw new Error('missing first user');
  const transcriptStyle = getComputedStyle(transcript);
  const contentTop =
    transcript.getBoundingClientRect().top +
    Number.parseFloat(transcriptStyle.paddingTop);
  return firstUser.getBoundingClientRect().top - contentTop;
}

function sample(label: string) {
  const element = probeScroller();
  return {
    bottom: element.scrollHeight - element.clientHeight,
    height: element.scrollHeight,
    label,
    top: element.scrollTop,
  };
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

let jumpToLatest = () => {};

function Probe({ create }: { create: CreateElement }) {
  const scroll = useChatScroller({
    active: true,
    activeId: 'transcript-scroll-probe',
    draft: '',
    messages,
  });
  jumpToLatest = scroll.jumpToLatest;
  return create(
    'div',
    { className: 'app desktop-frame probe-shell' },
    create(
      'main',
      { className: 'chat-page enhanced-chat' },
      create(
        'div',
        { className: 'chat-stage' },
        create(
          'div',
          {
            className: 'conversation',
            onScroll: scroll.onScroll,
            ref: scroll.scroller,
          },
          create(
            'div',
            {
              'aria-label': 'Conversation',
              'aria-live': 'off',
              className: 'chat-transcript',
              role: 'log',
            },
            Array.from({ length: TURNS }, (_, index) =>
              probeTurn(create, index),
            ),
          ),
        ),
      ),
    ),
  );
}

async function probeBehavior() {
  await delay(450);
  const scroller = probeScroller();
  const user = focusMetrics('[data-focus-user]');
  const answer = focusMetrics('[data-focus-answer]');
  const spacing = spacingMetrics();
  const countAnimations = (turn: string) =>
    animationTurns.filter((value) => value === turn).length;
  const initialLastAnimations = countAnimations(String(LAST_TURN));
  const turn20Before = countAnimations('20');
  const turn20 = document.querySelector('[data-turn="20"]');
  if (!(turn20 instanceof HTMLElement)) throw new Error('missing turn 20');
  const scrollerRect = scroller.getBoundingClientRect();
  scroller.scrollTop =
    turn20.getBoundingClientRect().top +
    scroller.scrollTop -
    scrollerRect.top -
    80;
  await delay(450);
  const turn20AfterReveal = countAnimations('20') - turn20Before;
  scroller.scrollTop = 0;
  await nextFrame();
  const preGrowthBottom = scroller.scrollHeight - scroller.clientHeight;
  const started = performance.now();
  jumpToLatest();
  const reply = document.querySelector(
    `[data-turn="${LAST_TURN}"] .reply-text`,
  );
  if (!(reply instanceof HTMLElement)) throw new Error('missing last reply');
  const growth = document.createElement('p');
  growth.textContent =
    'Streaming growth during the Latest jump keeps the transcript resizing. '.repeat(
      2,
    );
  reply.append(growth);
  const samples = [];
  for (const at of [0, 60, 150, 300, 600, 1100]) {
    const wait = at - (performance.now() - started);
    if (wait > 0) await delay(wait);
    samples.push(sample(`${at}ms`));
  }
  await delay(1000);
  const final = sample('final');
  scroller.scrollTop = 0;
  await delay(300);
  const firstUserTop = firstUserTopDelta();
  return {
    answer,
    final,
    initialLastAnimations,
    preGrowthBottom,
    reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    samples,
    spacing: { ...spacing, firstUserTopDelta: firstUserTop },
    turn20AfterReveal,
    user,
  };
}

const animationTurns: string[] = [];

export function startTranscriptScrollPage({
  createElement,
  createRoot,
  flushSync,
}: ReactPorts) {
  document.addEventListener(
    'animationstart',
    (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const turn = event.target.closest('.chat-turn');
      if (turn instanceof HTMLElement)
        animationTurns.push(turn.dataset.turn ?? '');
    },
    true,
  );
  const host = document.getElementById('root');
  if (!host) throw new Error('The page has no root');
  flushSync(() => {
    createRoot(host).render(createElement(Probe, { create: createElement }));
  });
  void probeBehavior().then(
    (result) => {
      const output = document.createElement('script');
      output.type = 'application/json';
      output.id = TRANSCRIPT_SCROLL_RESULT_ID;
      output.textContent = JSON.stringify(result);
      document.body.append(output);
      document.documentElement.dataset.probePassed = 'true';
    },
    (error: unknown) => {
      const output = document.createElement('script');
      output.type = 'application/json';
      output.id = TRANSCRIPT_SCROLL_RESULT_ID;
      output.textContent = JSON.stringify({ error: String(error) });
      document.body.append(output);
      document.documentElement.dataset.probePassed = 'true';
    },
  );
}
