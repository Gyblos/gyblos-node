import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { ChatController } from '@gyblos/desktop/chat-controller';
import { MESSAGE_STATE, messageStreaming } from '@gyblos/desktop/chat-state';
import {
  coalesceDeltas,
  type FrameScheduler,
} from '@gyblos/desktop/stream-coalescing';
import { followStream } from '@gyblos/desktop/stream-progress';
import { FREE_STREAM } from '@gyblos/protocol/constants';

const model = {
  id: 'synthetic',
  name: 'Synthetic model',
  free: true,
  image: { src: '/synthetic.svg' },
};
class FrameLoop implements FrameScheduler {
  private callbacks = new Map<number, () => void>();
  private nextId = 0;
  request(callback: () => void) {
    const handle = this.nextId++;
    this.callbacks.set(handle, callback);
    return () => {
      this.callbacks.delete(handle);
    };
  }
  get pending() {
    return this.callbacks.size;
  }
  frame() {
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of callbacks) callback();
  }
}
function collect() {
  const renders: string[] = [];
  return { renders, emit: (text: string) => renders.push(text) };
}
function answerText(chat: ChatController, conversation: string) {
  return chat
    .getSnapshot()
    .sessions.find((item) => item.id === conversation)!
    .messages.at(-1)!;
}
void test('a burst of deltas renders once per animation frame', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  for (let index = 0; index < 500; index++)
    deltas.push(`part ${index} `, index);
  assert.deepEqual(renders, []);
  assert.equal(frames.pending, 1);
  frames.frame();
  assert.equal(renders.length, 1);
  for (let index = 0; index < 20; index++) deltas.push(`tail ${index} `, index);
  assert.equal(renders.length, 1);
  frames.frame();
  assert.equal(renders.length, 2);
  assert.match(renders[1]!, /^tail 0 tail 1 /);
});
void test('the rendered text is the exact concatenation of the deltas', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  const chunks = [
    'Hello',
    ', ',
    '**world**',
    '\n\n',
    '```ts\n',
    'const a = 1;',
    '\n```',
    '\nbye',
  ];
  chunks.forEach((chunk, index) => {
    deltas.push(chunk, index);
    if (index % 3 === 2) frames.frame();
  });
  deltas.flush();
  assert.equal(renders.join(''), chunks.join(''));
  assert.equal(renders.length, 3);
  assert.equal(frames.pending, 0);
});
void test('each render carries the arrival time of its first delta', () => {
  const frames = new FrameLoop();
  const arrivals: [string, number][] = [];
  const deltas = coalesceDeltas(frames, (text, at) =>
    arrivals.push([text, at]),
  );
  deltas.push('first ', 4);
  deltas.push('second ', 9);
  frames.frame();
  deltas.push('third ', 21);
  deltas.flush();
  assert.deepEqual(arrivals, [
    ['first second ', 4],
    ['third ', 21],
  ]);
});
void test('a hostile stream at the maximum event count never renders per delta', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  const total = FREE_STREAM.maxEvents + 2;
  let pushed = 0;
  let frameCount = 0;
  for (let index = 0; index < total; index++) {
    const chunk = `d${index % 10}`;
    pushed += chunk.length;
    deltas.push(chunk, index);
    if (index % 512 === 511) {
      frames.frame();
      frameCount++;
    }
  }
  frames.frame();
  frameCount++;
  deltas.flush();
  assert.equal(renders.length, frameCount);
  assert.ok(renders.length < total / 100);
  assert.equal(
    renders.reduce((sum, text) => sum + text.length, 0),
    pushed,
  );
  assert.equal(frames.pending, 0);
});
void test('flush delivers buffered text at once and cancels the pending frame', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  deltas.push('interrupted', 3);
  deltas.flush();
  assert.deepEqual(renders, ['interrupted']);
  assert.equal(frames.pending, 0);
  deltas.flush();
  assert.deepEqual(renders, ['interrupted']);
});
void test('empty deltas never schedule a frame', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  deltas.push('', 2);
  assert.equal(frames.pending, 0);
  deltas.flush();
  assert.deepEqual(renders, []);
});
void test('paid answers render once per frame and keep every delta', () => {
  const chat = new ChatController('a');
  const frames = new FrameLoop();
  let notifications = 0;
  chat.subscribe(() => notifications++);
  const conversation = chat.startPayment('hello', model, 'run-1');
  assert.ok(conversation);
  const deltas = coalesceDeltas(frames, (text, at) =>
    chat.appendBuyer(conversation, 'run-1', text, at),
  );
  const chunks: string[] = [];
  for (let index = 0; index < 300; index++) {
    const chunk = `chunk ${index} `;
    chunks.push(chunk);
    deltas.push(chunk, index);
    if (index % 100 === 99) frames.frame();
  }
  deltas.flush();
  assert.equal(answerText(chat, conversation).text, chunks.join(''));
  assert.equal(notifications, 4);
  assert.equal(frames.pending, 0);
});
void test('cancelling an answer keeps text buffered in the pending frame', () => {
  const chat = new ChatController('a');
  const frames = new FrameLoop();
  const conversation = chat.startPayment('hello', model, 'run-1');
  assert.ok(conversation);
  const deltas = coalesceDeltas(frames, (text, at) =>
    chat.appendBuyer(conversation, 'run-1', text, at),
  );
  deltas.push('AAA ', 1);
  frames.frame();
  deltas.push('BBB ', 2);
  chat.stopBuyer(conversation, 'run-1', () => deltas.flush());
  deltas.flush();
  const answer = answerText(chat, conversation);
  assert.equal(answer.state, MESSAGE_STATE.STOPPED);
  assert.equal(answer.text, 'AAA BBB ');
});
void test('the first text metric records delta arrival, not frame paint', () => {
  let now = 0;
  const chat = new ChatController(
    'a',
    () => now,
    () => now,
  );
  const frames = new FrameLoop();
  const conversation = chat.startPayment('hello', model, 'run-1');
  assert.ok(conversation);
  const deltas = coalesceDeltas(frames, (text, at) =>
    chat.appendBuyer(conversation, 'run-1', text, at),
  );
  deltas.push('AAA ', 5);
  now = 60;
  frames.frame();
  deltas.push('BBB ', 70);
  now = 120;
  frames.frame();
  assert.equal(answerText(chat, conversation).activity?.first, 5);
});
void test('the renderer stream feeds the coalescer and ignores other runs', () => {
  const frames = new FrameLoop();
  const listeners: ((value: { id: unknown; text: string }) => void)[] = [];
  let unsubscribed = 0;
  const bridge = {
    onProgress: (listener: (value: { id: unknown; text: string }) => void) => {
      listeners.push(listener);
      return () => {
        unsubscribed++;
      };
    },
  };
  const rendered: string[] = [];
  let now = 0;
  const follow = followStream(
    bridge,
    'run-1',
    frames,
    () => now,
    (text) => rendered.push(text),
  );
  listeners[0]!({ id: 'run-1', text: 'A' });
  listeners[0]!({ id: 'run-2', text: 'ignored' });
  listeners[0]!({ id: 'run-1', text: 'B' });
  frames.frame();
  follow.coalescer.flush();
  follow.stop();
  now = 50;
  listeners[0]!({ id: 'run-1', text: 'late' });
  frames.frame();
  assert.deepEqual(rendered, ['AB']);
  assert.equal(unsubscribed, 1);
  assert.equal(frames.pending, 0);
});
void test('the buyer stream hook follows progress through the coalescer', async () => {
  const source = await readFile('apps/desktop/src/ui/useX402.ts', 'utf8');
  assert.match(source, /followStream\(/);
  assert.doesNotMatch(source, /onDelta\(progress\.text\)/);
  assert.match(source, /follow\?\.coalescer\.flush\(\)/);
  const chat = await readFile('apps/desktop/src/ui/useChatStop.ts', 'utf8');
  assert.match(chat, /stopBuyer\(current\.id, id, \(\) => x402\.flush\(id\)\)/);
});
void test('only pending answers with text render as streaming', () => {
  assert.equal(
    messageStreaming({ text: 'partial', state: MESSAGE_STATE.PENDING }),
    true,
  );
  assert.equal(
    messageStreaming({ text: '', state: MESSAGE_STATE.PENDING }),
    false,
  );
  assert.equal(
    messageStreaming({ text: 'finished', state: MESSAGE_STATE.COMPLETE }),
    false,
  );
  assert.equal(
    messageStreaming({ text: 'partial', state: MESSAGE_STATE.STOPPED }),
    false,
  );
  assert.equal(
    messageStreaming({ text: 'partial', state: MESSAGE_STATE.FAILED }),
    false,
  );
});
