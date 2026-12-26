import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buyerAccess,
  dispatchFrame,
  tunnel,
  type BridgeSocket,
} from '@gyblos/gateway/broker';

function mock() {
  const sent: string[] = [];
  const closed: string[] = [];
  const listeners = new Map<string, (event: { data: unknown }) => void>();
  const peer: BridgeSocket = {
    accept: () => {},
    send: (data) => {
      sent.push(data);
    },
    close: () => {
      closed.push('closed');
    },
    on: (event, fn) => {
      listeners.set(event, fn);
    },
  };
  const id = crypto.randomUUID();
  const emit = (body: Record<string, unknown>) =>
    listeners.get('message')?.({ data: JSON.stringify({ id, ...body }) });
  return { peer, sent, id, emit, closed };
}

void test('one buyer credential per account, no cross-account routing', async () => {
  const secret = 'X'.repeat(64);
  const accounts = JSON.stringify([
    { login: 'pilot', id: '21', secret },
    { login: 'other', id: '22', secret: 'Y'.repeat(64) },
  ]);
  assert.equal(await buyerAccess(accounts, '21', 'Bearer ' + secret), '21');
  assert.equal(
    await buyerAccess(accounts, '22', 'Bearer ' + secret),
    undefined,
  );
  assert.equal(
    await buyerAccess(accounts, '21', 'Bearer ' + secret + '!'),
    undefined,
  );
  assert.equal(await buyerAccess(accounts, '21', undefined), undefined);
});
void test('bridge relays chunks before completion and cancels only the active call', async () => {
  const { peer, id, emit, sent, closed } = mock();
  const result = tunnel(
    peer,
    id,
    'chat',
    { model: 'test' },
    new AbortController().signal,
  );
  assert.equal(sent.length, 1);
  emit({ type: 'head', status: 200, sse: true });
  emit({ type: 'chunk', data: 'hello' });
  const res = await result;
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body?.getReader();
  assert.ok(reader);
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'hello');
  await reader.cancel();
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[1] ?? ''), { id, type: 'cancel' });
  assert.equal(closed.length, 1);
});
void test('late or mismatched bridge replies are never forwarded', async () => {
  const { peer, id, emit } = mock();
  const result = tunnel(peer, id, 'models', {}, new AbortController().signal);
  emit({ id: crypto.randomUUID(), type: 'head', status: 200, sse: false });
  assert.equal((await result).status, 503);
});
void test('connector passes a bounded stream and strips transport headers', async () => {
  const id = crypto.randomUUID();
  const received: unknown[] = [];
  await dispatchFrame(
    id,
    async () =>
      new Response('answer', {
        headers: { 'content-type': 'text/event-stream', 'x-canary': 'secret' },
      }),
    (item) => {
      received.push(item);
    },
  );
  assert.deepEqual(received, [
    { id, type: 'head', status: 200, sse: true },
    { id, type: 'chunk', data: 'answer' },
    { id, type: 'end' },
  ]);
});
void test('large escaped answers stay within the serialized bridge frame limit without splitting unicode', async () => {
  const value = '\\"🛠'.repeat(415000);
  const frames: string[] = [];
  const pieces: string[] = [];
  const id = crypto.randomUUID();
  await dispatchFrame(
    id,
    async () => Response.json({ value }),
    (item) => {
      frames.push(JSON.stringify(item));
      if (item.type === 'chunk') pieces.push(item.data);
    },
  );
  assert.equal(pieces.join(''), JSON.stringify({ value }));
  assert.ok(frames.every((item) => Buffer.byteLength(item) <= 4 * 1024 * 1024));
  assert.ok(pieces.every((piece) => !/[\uD800-\uDFFF]/u.test(piece)));
});
