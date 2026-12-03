// Exercises the renderer's session coordinator with a deterministic synthetic clock.
// No DOM, wallet, network, inference, persistence or payment side effects.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ChatController,
  type ChatScheduler,
} from '@gyblos/desktop/chat-controller';
import { CHAT_PHASE, MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { DEMO_AUTH } from '@gyblos/desktop/demo-account';

const model = {
  id: 'synthetic',
  name: 'Synthetic model',
  free: true,
  image: { src: '/synthetic.svg' },
};
class Clock implements ChatScheduler {
  private time = 0;
  private nextId = 0;
  private readonly tasks = new Map<
    number,
    { at: number; callback: () => void }
  >();
  readonly callbacks: (() => void)[] = [];
  schedule = (callback: () => void, delay: number) => {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.time + delay, callback });
    this.callbacks.push(callback);
    return () => {
      this.tasks.delete(id);
    };
  };
  advance(duration: number) {
    const end = this.time + duration;
    while (true) {
      const next = [...this.tasks]
        .filter(([, task]) => task.at <= end)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!next) break;
      this.tasks.delete(next[0]);
      this.time = next[1].at;
      next[1].callback();
    }
    this.time = end;
  }
  get pending() {
    return this.tasks.size;
  }
}
function setup() {
  const chat = new ChatController('a');
  const clock = new Clock();
  const detach = chat.attachScheduler(clock);
  return { chat, clock, detach };
}
function session(chat: ChatController, id: string) {
  return chat.getSnapshot().sessions.find((item) => item.id === id)!;
}
function start(chat: ChatController, id: string) {
  return chat.start(
    'A synthetic question',
    model,
    [],
    id,
    () => DEMO_AUTH.APPROVED,
  );
}

void test('new chat preserves a running answer and the old follow-up draft', () => {
  const { chat } = setup();
  start(chat, 'run-a');
  chat.setDraft('Follow-up in a');
  chat.newChat('b');
  assert.equal(session(chat, 'a').run?.id, 'run-a');
  assert.equal(session(chat, 'a').draft, 'Follow-up in a');
  assert.equal(session(chat, 'b').messages.length, 0);
  assert.equal(session(chat, 'b').draft, '');
});
void test('history selection leaves both sessions running and preserves distinct drafts', () => {
  const { chat } = setup();
  start(chat, 'run-a');
  chat.setDraft('Draft a');
  chat.newChat('b');
  start(chat, 'run-b');
  chat.setDraft('Draft b');
  chat.openChat('a');
  assert.equal(session(chat, 'a').run?.id, 'run-a');
  assert.equal(session(chat, 'b').run?.id, 'run-b');
  assert.equal(session(chat, 'a').draft, 'Draft a');
  assert.equal(session(chat, 'b').draft, 'Draft b');
});
void test('background responses complete while a third chat remains empty', () => {
  const { chat, clock } = setup();
  start(chat, 'run-a');
  chat.newChat('b');
  start(chat, 'run-b');
  chat.newChat('c');
  chat.setDraft('Unsent c');
  clock.advance(10000);
  for (const id of ['a', 'b']) {
    assert.equal(session(chat, id).run, null);
    assert.equal(
      session(chat, id).messages.at(-1)?.state,
      MESSAGE_STATE.COMPLETE,
    );
    assert.ok(session(chat, id).messages.at(-1)!.text.length > 0);
  }
  assert.equal(chat.getSnapshot().activeId, 'c');
  assert.equal(session(chat, 'c').draft, 'Unsent c');
  assert.deepEqual(session(chat, 'c').messages, []);
  assert.equal(clock.pending, 0);
});
void test('rapid navigation and typing do not restart response deadlines', () => {
  const { chat, clock } = setup();
  start(chat, 'run-a');
  clock.advance(250);
  chat.newChat('b');
  for (let index = 0; index < 5; index++) {
    chat.openChat('a');
    chat.setDraft('Draft a ' + index);
    chat.openChat('b');
    chat.setDraft('Draft b ' + index);
  }
  clock.advance(650);
  assert.equal(session(chat, 'a').run?.phase, CHAT_PHASE.RESPONDING);
  assert.equal(session(chat, 'a').draft, 'Draft a 4');
  assert.equal(session(chat, 'b').draft, 'Draft b 4');
});
void test('stop affects only the active answer and retains its partial output', () => {
  const { chat, clock } = setup();
  start(chat, 'run-a');
  chat.newChat('b');
  start(chat, 'run-b');
  clock.advance(1030);
  const partial = session(chat, 'b').messages.at(-1)!.text;
  assert.ok(partial.length > 0);
  chat.stop();
  assert.equal(
    session(chat, 'b').messages.at(-1)?.state,
    MESSAGE_STATE.STOPPED,
  );
  assert.equal(session(chat, 'b').messages.at(-1)?.text, partial);
  clock.advance(10000);
  assert.equal(
    session(chat, 'a').messages.at(-1)?.state,
    MESSAGE_STATE.COMPLETE,
  );
  assert.equal(session(chat, 'b').messages.at(-1)?.text, partial);
});
void test('detaching cancels timers and stale callbacks cannot change a remounted controller', () => {
  const { chat, clock, detach } = setup();
  start(chat, 'run-a');
  const stale = clock.callbacks[0]!;
  detach();
  assert.equal(clock.pending, 0);
  const snapshot = chat.getSnapshot();
  stale();
  assert.equal(chat.getSnapshot(), snapshot);
  const detachAgain = chat.attachScheduler(clock);
  clock.advance(900);
  assert.equal(session(chat, 'a').run?.phase, CHAT_PHASE.RESPONDING);
  detachAgain();
  assert.equal(clock.pending, 0);
});
void test('a late stopped callback cannot overwrite a replacement response', () => {
  const { chat, clock } = setup();
  start(chat, 'run-a');
  const stale = clock.callbacks[0]!;
  chat.stop();
  start(chat, 'run-b');
  const snapshot = chat.getSnapshot();
  stale();
  assert.equal(chat.getSnapshot(), snapshot);
  assert.equal(session(chat, 'a').run?.id, 'run-b');
});
void test('offline stops existing runs without dropping drafts or silently resuming them', () => {
  const { chat, clock } = setup();
  start(chat, 'run-a');
  chat.setDraft('Unsent');
  chat.setOnline(false);
  clock.advance(10000);
  chat.setOnline(true);
  assert.equal(session(chat, 'a').run, null);
  assert.equal(session(chat, 'a').draft, 'Unsent');
  assert.equal(clock.pending, 0);
});
for (const [status, expected] of [
  [DEMO_AUTH.BALANCE, /balance.*free model/i],
  [DEMO_AUTH.LIMIT, /daily.*limit.*free model/i],
  [DEMO_AUTH.OFFLINE, /connection.*paused.*draft/i],
] as const) {
  void test(`a blocked ${status} send stays in its chat, retains the draft and explains the reason`, () => {
    const { chat, clock } = setup();
    chat.setDraft('Unsent draft');
    assert.equal(
      chat.start('Unsent draft', model, [], 'blocked', () => status),
      false,
    );
    const before = session(chat, 'a');
    assert.equal(chat.getSnapshot().activeId, 'a');
    assert.equal(before.draft, 'Unsent draft');
    assert.deepEqual(before.messages, []);
    assert.match(before.notice, expected);
    assert.equal(clock.pending, 0);
    chat.newChat('b');
    assert.equal(session(chat, 'b').notice, '');
    chat.openChat('a');
    assert.equal(session(chat, 'a').notice, before.notice);
    assert.equal(start(chat, 'allowed'), true);
    assert.equal(session(chat, 'a').notice, '');
    assert.equal(session(chat, 'a').draft, '');
  });
}
void test('an offline controller explains the block without invoking authorization', () => {
  const { chat } = setup();
  chat.setOnline(false);
  chat.setDraft('Offline draft');
  assert.equal(
    chat.start('Offline draft', model, [], 'blocked', () => {
      throw new Error('Must not authorize');
    }),
    false,
  );
  assert.match(session(chat, 'a').notice, /connection.*paused.*draft/i);
});
void test('rapid duplicate sends do not invoke authorization twice', () => {
  const { chat } = setup();
  let calls = 0;
  const authorize = () => {
    calls++;
    return DEMO_AUTH.APPROVED;
  };
  assert.equal(chat.start('Question', model, [], 'one', authorize), true);
  assert.equal(chat.start('Question', model, [], 'two', authorize), false);
  assert.equal(calls, 1);
  assert.equal(session(chat, 'a').messages.length, 2);
});

void test('a deferred copy failure stays with its originating conversation', async () => {
  const { chat } = setup();
  const origin = chat.getSnapshot().activeId;
  const copy = Promise.reject(new Error('Synthetic clipboard rejection')).catch(
    () => {
      chat.setNotice('Copy unavailable', origin);
    },
  );
  chat.newChat('b');
  await copy;
  assert.equal(session(chat, 'a').notice, 'Copy unavailable');
  assert.equal(session(chat, 'b').notice, '');
});

void test('choosing a free model clears paid blockers but preserves unrelated notices and drafts', () => {
  const { chat } = setup();
  chat.setDraft('Draft a');
  chat.start('Draft a', model, [], 'blocked-a', () => DEMO_AUTH.BALANCE);
  chat.newChat('b', 'Draft b');
  chat.setNotice('Copy unavailable');
  chat.modelChanged(true);
  assert.equal(session(chat, 'a').notice, '');
  assert.equal(session(chat, 'a').draft, 'Draft a');
  assert.equal(session(chat, 'b').notice, 'Copy unavailable');
  assert.equal(session(chat, 'b').draft, 'Draft b');
});

void test('one conversation retains its draft and both preview and paid replies in send order', () => {
  const { chat, clock } = setup();
  start(chat, 'preview');
  clock.advance(10000);
  chat.setDraft('A paid question');
  const origin = chat.startPayment('A paid question', model, 'paid');
  assert.equal(origin, 'a');
  assert.equal(clock.pending, 0);
  assert.equal(session(chat, 'a').messages.length, 4);
  chat.setDraft('Next draft');
  chat.completePayment('a', 'paid', 'Real service answer', model);
  assert.equal(session(chat, 'a').draft, 'Next draft');
  assert.equal(
    session(chat, 'a').messages[1]?.paymentMethod,
    PAYMENT_METHOD.USDC,
  );
  assert.equal(
    session(chat, 'a').messages[3]?.paymentMethod,
    PAYMENT_METHOD.USDC,
  );
  assert.equal(session(chat, 'a').messages[3]?.text, 'Real service answer');
  start(chat, 'preview-again');
  clock.advance(10000);
  assert.equal(session(chat, 'a').messages.length, 6);
  assert.equal(session(chat, 'a').messages[3]?.text, 'Real service answer');
});

void test('paid responses remain with their originating conversation and cannot complete twice', () => {
  const { chat } = setup();
  chat.startPayment('Question', model, 'paid');
  chat.newChat('b', 'Other draft');
  chat.completePayment('a', 'paid', 'Received answer', model);
  chat.completePayment('a', 'paid', 'Duplicate answer', model);
  assert.equal(chat.getSnapshot().activeId, 'b');
  assert.equal(session(chat, 'a').messages.at(-1)?.text, 'Received answer');
  assert.equal(session(chat, 'a').messages.length, 2);
  assert.equal(session(chat, 'b').draft, 'Other draft');
  assert.deepEqual(session(chat, 'b').messages, []);
});

void test('a paid run is never advanced, stopped or duplicated by preview controls', () => {
  const { chat, clock } = setup();
  chat.startPayment('Question', model, 'paid');
  chat.stop();
  chat.setOnline(false);
  clock.advance(10000);
  assert.equal(session(chat, 'a').paymentRun?.id, 'paid');
  assert.equal(
    session(chat, 'a').messages.at(-1)?.state,
    MESSAGE_STATE.PENDING,
  );
  assert.equal(chat.startPayment('Duplicate', model, 'other'), null);
  assert.equal(start(chat, 'preview'), false);
  assert.equal(clock.pending, 0);
});

void test('failed paid sends preserve newer drafts and reject late completion', () => {
  const { chat } = setup();
  chat.setDraft('Original');
  chat.startPayment('Original', model, 'one');
  chat.failPayment('a', 'one', 'Review in Payments');
  assert.equal(session(chat, 'a').draft, 'Original');
  assert.equal(session(chat, 'a').messages.at(-1)?.state, MESSAGE_STATE.FAILED);
  chat.startPayment('Original', model, 'two');
  chat.setDraft('Newer draft');
  chat.failPayment('a', 'two', 'Unavailable');
  chat.completePayment('a', 'two', 'Late answer', model);
  assert.equal(session(chat, 'a').draft, 'Newer draft');
  assert.equal(session(chat, 'a').messages.at(-1)?.text, '');
  assert.equal(session(chat, 'a').notice, 'Unavailable');
});

void test('user message send times are captured once and survive history and payment changes', () => {
  const firstTime = Date.parse('2026-01-01T12:30:00.000Z');
  const secondTime = Date.parse('2026-01-01T12:35:00.000Z');
  let now = firstTime;
  const chat = new ChatController('a', () => now);
  start(chat, 'preview');
  assert.equal(session(chat, 'a').messages[0]?.sentAt, firstTime);
  chat.stop();
  now = secondTime;
  chat.startPayment('Paid question', model, 'paid');
  assert.equal(session(chat, 'a').messages[2]?.sentAt, secondTime);
  chat.completePayment('a', 'paid', 'Received later', model);
  chat.newChat('b');
  chat.openChat('a');
  chat.setDraft('Edited draft');
  assert.equal(session(chat, 'a').messages[0]?.sentAt, firstTime);
  assert.equal(session(chat, 'a').messages[2]?.sentAt, secondTime);
});
