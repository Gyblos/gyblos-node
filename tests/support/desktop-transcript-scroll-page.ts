import { useChatScroller } from '@gyblos/desktop/use-chat-scroller';

import type {
  AnimationMetrics,
  BaselineResult,
  FocusMetrics,
  JumpPreparation,
  JumpStart,
  ScrollMetrics,
  ScrollTraceEntry,
  SpacingMetrics,
} from './desktop-transcript-scroll-case';
import { stepClockByFrame } from './desktop-transcript-scroll-clock';
import {
  LAST_TURN,
  probeTurn,
  transcriptMessages,
  TURNS,
  type CreateElement,
} from './desktop-transcript-scroll-fixture';

const TRACE_LIMIT = 3000;

type UseState = <T>(initial: T) => [T, (next: T) => void];
type ReactPorts = {
  createElement: CreateElement;
  createRoot(root: HTMLElement): { render(element: unknown): void };
  flushSync(work: () => void): void;
  useState: UseState;
};

type TranscriptScrollProbe = {
  animation(): AnimationMetrics;
  baseline(): Promise<BaselineResult>;
  beginJump(): JumpPreparation;
  focusScroller(): void;
  grow(): void;
  jump(grow: boolean): JumpStart;
  metrics(): ScrollMetrics;
  pageUpStart?: ScrollMetrics;
  setActive(active: boolean): void;
  setScrollTop(top: number): void;
  stepClockByFrame(): void;
  trace(): ScrollTraceEntry[];
};

declare global {
  interface Window {
    transcriptScrollProbe: TranscriptScrollProbe;
  }
}

function probeScroller() {
  const element = document.querySelector('.conversation');
  if (!(element instanceof HTMLElement)) throw new Error('missing scroller');
  return element;
}

function focusMetrics(selector: string): FocusMetrics {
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
  const scrollerRect = probeScroller().getBoundingClientRect();
  const userMessage = turn.querySelector('.chat-user-message');
  if (!(userMessage instanceof HTMLElement))
    throw new Error('missing user message');
  const transcriptContentRight =
    transcriptRect.right - Number.parseFloat(transcriptStyle.paddingRight);
  const ringRight = buttonRect.right + allowance;
  const ringBottom = buttonRect.bottom + allowance;
  return {
    allowance,
    bottomSlack: turnRect.bottom - ringBottom,
    focusVisible: button.matches(':focus-visible'),
    leftSlack: buttonRect.left - allowance - turnRect.left,
    rightSlack: turnRect.right - ringRight,
    scrollerBottomSlack: scrollerRect.bottom - ringBottom,
    scrollerLeftSlack: buttonRect.left - allowance - scrollerRect.left,
    scrollerRightSlack: scrollerRect.right - ringRight,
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

function animationMetrics(): AnimationMetrics {
  const user = document.querySelector(
    `[data-turn="${LAST_TURN}"] > .chat-user-message`,
  );
  const answer = document.querySelector(
    `[data-turn="${LAST_TURN}"] > .chat-answer`,
  );
  if (!(user instanceof HTMLElement) || !(answer instanceof HTMLElement)) {
    throw new Error('missing latest turn');
  }
  const userStyle = getComputedStyle(user);
  const answerStyle = getComputedStyle(answer);
  return {
    answerDelay: answerStyle.animationDelay,
    answerDuration: answerStyle.animationDuration,
    answerName: answerStyle.animationName,
    userDelay: userStyle.animationDelay,
    userDuration: userStyle.animationDuration,
    userName: userStyle.animationName,
  };
}

function metrics(): ScrollMetrics {
  const element = probeScroller();
  const root = document.querySelector('.chat-root');
  return {
    bottom: element.scrollHeight - element.clientHeight,
    height: element.scrollHeight,
    hidden: root instanceof HTMLElement && root.hasAttribute('hidden'),
    top: element.scrollTop,
  };
}

const scrollTrace: ScrollTraceEntry[] = [];

function pushTrace() {
  scrollTrace.push({ at: performance.now(), ...metrics() });
  if (scrollTrace.length > TRACE_LIMIT) scrollTrace.shift();
}

function recordTrace() {
  const element = document.querySelector('.conversation');
  if (element instanceof HTMLElement) pushTrace();
  requestAnimationFrame(recordTrace);
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function growLast() {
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
}

let jumpToLatest = () => {};
let setProbeActive = (_active: boolean) => {};

function Probe({
  create,
  useState,
}: {
  create: CreateElement;
  useState: UseState;
}) {
  const [active, setActive] = useState(true);
  setProbeActive = setActive;
  const scroll = useChatScroller({
    active,
    activeId: 'transcript-scroll-probe',
    draft: '',
    messages: transcriptMessages,
  });
  jumpToLatest = scroll.jumpToLatest;
  return create(
    'div',
    { className: 'app desktop-frame probe-shell' },
    create(
      'div',
      { className: 'chat-root', hidden: !active },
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
              tabIndex: -1,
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
    ),
  );
}

const animationTurns: string[] = [];

async function baseline(): Promise<BaselineResult> {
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
  await delay(150);
  const firstUserTop = firstUserTopDelta();
  return {
    answer,
    animation: animationMetrics(),
    initialLastAnimations,
    spacing: { ...spacing, firstUserTopDelta: firstUserTop },
    turn20AfterReveal,
    user,
  };
}

window.transcriptScrollProbe = {
  animation: animationMetrics,
  baseline,
  beginJump() {
    const element = probeScroller();
    element.scrollTop = 0;
    scrollTrace.length = 0;
    return { preGrowthBottom: element.scrollHeight - element.clientHeight };
  },
  focusScroller() {
    const element = probeScroller();
    element.focus();
    element.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'PageUp') this.pageUpStart = metrics();
      },
      { capture: true, once: true },
    );
  },
  grow: growLast,
  jump(grow: boolean) {
    const startedAt = performance.now();
    jumpToLatest();
    if (grow) growLast();
    return { startedAt };
  },
  metrics,
  setActive(active: boolean) {
    setProbeActive(active);
  },
  setScrollTop(top: number) {
    probeScroller().scrollTop = top;
  },
  stepClockByFrame,
  trace() {
    return scrollTrace.slice();
  },
};

export function startTranscriptScrollPage({
  createElement,
  createRoot,
  flushSync,
  useState,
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
    createRoot(host).render(
      createElement(Probe, { create: createElement, useState }),
    );
  });
  probeScroller().addEventListener('scroll', pushTrace, { passive: true });
  requestAnimationFrame(recordTrace);
}
