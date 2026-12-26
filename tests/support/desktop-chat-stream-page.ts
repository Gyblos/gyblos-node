import { createSession, type ChatMessage } from '@gyblos/desktop/chat-state';
import { ChatTranscript, groupTurns } from '@gyblos/desktop/chat-transcript';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { CHAT_ROLE, MESSAGE_STATE } from '@gyblos/desktop/ui-constants';

import { CHAT_STREAM, type ChatStreamCounts } from './desktop-chat-stream-case';

type ReactPorts = {
  createElement(type: unknown, props: object): unknown;
  createRoot(root: HTMLElement): { render(element: unknown): void };
  flushSync(work: () => void): void;
};

const counts: ChatStreamCounts = { parses: 0, bodies: 0 };

function message(
  id: string,
  role: ChatMessage['role'],
  text: string,
  state: ChatMessage['state'] = MESSAGE_STATE.COMPLETE,
): ChatMessage {
  return {
    id,
    role,
    text,
    state,
    model: { id: 'model', name: 'Model', free: true },
    tools: [],
    paymentMethod: PAYMENT_METHOD.USDC,
    sentAt: null,
  };
}

function finishedAnswer(index: number) {
  return [
    `## Finished answer ${index}`,
    'A paragraph with **bold**, *emphasis*, `inline code` and a [link](https://docs.gyblos.com/en).',
    '- First step\n- Second step\n- Third step',
    '| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |',
    '```typescript\nfunction greeting(name: string): string {\n  return `Hello, ${name}.`;\n}\n```',
    '> A closing note that stays the same while another answer streams.',
  ].join('\n\n');
}

function history() {
  return Array.from({ length: CHAT_STREAM.FINISHED_ANSWERS }, (_, index) => [
    message(`${index}-user`, CHAT_ROLE.USER, `Question ${index}`),
    message(`${index}-answer`, CHAT_ROLE.ASSISTANT, finishedAnswer(index)),
  ]).flat();
}

function mount({ createElement, createRoot, flushSync }: ReactPorts) {
  const host = document.getElementById('root');
  if (!host) throw new Error('The page has no root');
  const root = createRoot(host);
  return (messages: ChatMessage[], copied = '') => {
    const session = { ...createSession('chat'), messages };
    const before = { ...counts };
    const started = performance.now();
    flushSync(() =>
      root.render(
        createElement(ChatTranscript, {
          turns: groupTurns(messages),
          session,
          copied,
          online: true,
          busy: false,
          recovery: () => null,
          onCopy: () => {},
          onDraft: () => {},
          onDetails: () => {},
        }),
      ),
    );
    return {
      ms: performance.now() - started,
      parses: counts.parses - before.parses,
      bodies: counts.bodies - before.bodies,
    };
  };
}

const bodies = () =>
  [...document.querySelectorAll('.chat-answer .reply-text')].map(
    (body) => body.innerHTML,
  );

export function startChatStreamPage(react: ReactPorts) {
  Object.assign(globalThis, { [CHAT_STREAM.COUNTER]: counts });
  const render = mount(react);
  const question = message('live-user', CHAT_ROLE.USER, 'Keep going');
  const past = [...history(), question];
  let text: string = CHAT_STREAM.DELTA;
  let liveKey = '';
  let liveAnswer: ChatMessage | undefined;
  const stableLive = (value: string, state: ChatMessage['state']) => {
    const key = state + '\0' + value;
    if (key !== liveKey) {
      liveKey = key;
      liveAnswer = message('live-answer', CHAT_ROLE.ASSISTANT, value, state);
    }
    if (!liveAnswer) throw new Error('The live answer was not created');
    return [...past, liveAnswer];
  };
  const mounted = render(stableLive(text, MESSAGE_STATE.PENDING));
  const finishedBefore = bodies().slice(0, -1);
  const deltas = Array.from({ length: CHAT_STREAM.DELTAS }, () => {
    text += CHAT_STREAM.DELTA;
    return render(stableLive(text, MESSAGE_STATE.PENDING));
  });
  const after = bodies();
  const finishedKept =
    JSON.stringify(after.slice(0, -1)) === JSON.stringify(finishedBefore);
  const streamed = after.at(-1);
  const unchanged = render(stableLive(text, MESSAGE_STATE.PENDING));
  const completed = render(stableLive(text, MESSAGE_STATE.COMPLETE));
  const copied = render(stableLive(text, MESSAGE_STATE.COMPLETE), '0-answer');
  const copiedLabels = document.querySelectorAll(
    '[aria-label="Response copied"]',
  ).length;
  const edited = stableLive(text, MESSAGE_STATE.COMPLETE).map((item) =>
    item.id === '0-answer' ? { ...item, text: 'Replaced answer' } : item,
  );
  const replaced = render(edited, '0-answer');
  const result = document.createElement('script');
  result.type = 'application/json';
  result.id = CHAT_STREAM.RESULT_ID;
  result.textContent = JSON.stringify({
    mounted,
    deltas,
    unchanged,
    completed,
    copied,
    copiedLabels,
    replaced,
    replacedBody: bodies()[0],
    finishedKept,
    streamed,
  });
  document.body.append(result);
  document.documentElement.dataset.probePassed = 'true';
}
