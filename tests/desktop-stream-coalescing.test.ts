import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatController } from '@gyblos/desktop/chat-controller';
import { MESSAGE_STATE, messageStreaming } from '@gyblos/desktop/chat-state';
import {
  coalesceDeltas,
  type FrameScheduler,
} from '@gyblos/desktop/stream-coalescing';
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
void test('a burst of deltas renders once per animation frame', () => {
  const frames = new FrameLoop();
  const { renders, emit } = collect();
  const deltas = coalesceDeltas(frames, emit);
  for (let index = 0; index < 500; index++) deltas.push(`part ${index} `);
  assert.deepEqual(renders, []);
  assert.equal(frames.pending, 1);
  frames.frame();
  assert.equal(renders.length, 1);
  for (let index = 0; index < 20; index++) deltas.push(`tail ${index} `);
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
    deltas.push(chunk);
    if (index % 3 === 2) frames.frame();
  });
  deltas.flush();
  assert.equal(renders.join(''), chunks.join(''));
  assert.equal(renders.length, 3);
  assert.equal(frames.pending, 0);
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
    const length = chunk.length;
    pushed += length;
    deltas.push(chunk);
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
  deltas.push('interrupted');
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
  deltas.push('');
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
  const deltas = coalesceDeltas(frames, (text) =>
    chat.appendBuyer(conversation, 'run-1', text),
  );
  const chunks: string[] = [];
  for (let index = 0; index < 300; index++) {
    const chunk = `chunk ${index} `;
    chunks.push(chunk);
    deltas.push(chunk);
    if (index % 100 === 99) frames.frame();
  }
  deltas.flush();
  const session = chat
    .getSnapshot()
    .sessions.find((item) => item.id === conversation)!;
  const answer = session.messages.at(-1)!;
  assert.equal(answer.text, chunks.join(''));
  assert.equal(notifications, 4);
  assert.equal(frames.pending, 0);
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
