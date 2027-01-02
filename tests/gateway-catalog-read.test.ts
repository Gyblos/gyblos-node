import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Connections } from '@gyblos/gateway/broker';
import { record } from '@gyblos/gateway/contract';

const binding = 'a'.repeat(43) + '=';
const rotated = 'b'.repeat(43) + '=';
const model = { models: [{ id: 'shared', trial: false }] };

class Socket {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  constructor(
    readonly tag: string,
    private data: unknown,
  ) {}
  serializeAttachment(data: unknown) {
    this.data = structuredClone(data);
  }
  deserializeAttachment() {
    return structuredClone(this.data);
  }
  send(text: string) {
    const frame: unknown = JSON.parse(text);
    assert.ok(record(frame));
    this.sent.push(frame);
  }
  close() {
    this.readyState = 3;
  }
}

function pool(name = 'free-west') {
  const sockets: Socket[] = [];
  const link = new Connections({
    id: { name },
    getTags: (peer: Socket) => [peer.tag],
    getWebSockets: (tag?: string) =>
      sockets.filter((s) => !tag || s.tag === tag),
  });
  const attach = (value: { tag: string; attachment: unknown } | undefined) => {
    assert.ok(value);
    const peer = new Socket(value.tag, value.attachment);
    sockets.push(peer);
    return peer;
  };
  const connect = (key = binding) => attach(link.connect(name, null, key));
  const emit = (buyer: Socket, index: number, body: Record<string, unknown>) =>
    link.message(buyer, JSON.stringify({ id: buyer.sent[index]?.id, ...body }));
  const answer = (buyer: Socket, index = 0) => {
    emit(buyer, index, { type: 'head', status: 200, sse: false });
    emit(buyer, index, { type: 'chunk', data: JSON.stringify(model) });
    emit(buyer, index, { type: 'end' });
  };
  return { link, attach, connect, emit, answer };
}
void test('100 concurrent readers share only one in-flight listing independently of chat, cancellation and later refresh', async (t) => {
  const { link, attach, connect, answer } = pool();
  const buyer = connect();
  const gone = new AbortController();
  const first = link.catalog(binding, gone.signal);
  const readers = Array.from({ length: 100 }, () =>
    link.catalog(binding, t.signal),
  );
  assert.equal(buyer.sent.length, 1);
  assert.equal(buyer.sent[0]?.command, 'models');
  assert.deepEqual(buyer.sent[0]?.body, {});
  const chat = attach(link.call(randomUUID(), binding));
  assert.equal(link.call(randomUUID(), binding), undefined);
  assert.equal((await link.catalog(rotated, t.signal)).status, 503);
  gone.abort();
  assert.equal((await first).status, 503);
  assert.equal(buyer.sent.length, 1);
  answer(buyer);
  for (const reply of await Promise.all(readers))
    assert.deepEqual(await reply.json(), model);
  assert.equal(chat.readyState, 1);
  const next = link.catalog(binding, t.signal);
  assert.equal(buyer.sent.length, 2);
  assert.notEqual(buyer.sent[0]?.id, buyer.sent[1]?.id);
  answer(buyer, 1);
  assert.equal((await next).status, 200);
});

void test('connection rotation and closure invalidate all old readers, including a same-secret replacement', async (t) => {
  const { link, connect, answer } = pool();
  const old = connect();
  const stale = link.catalog(binding, t.signal);
  const current = connect();
  const good = link.catalog(binding, t.signal);
  assert.equal((await stale).status, 503);
  answer(old);
  link.close(old);
  answer(current);
  assert.deepEqual(await (await good).json(), model);
  const last = link.catalog(binding, t.signal);
  link.close(current);
  assert.equal((await last).status, 503);
  assert.equal((await link.catalog(binding, t.signal)).status, 503);
});

void test('catalog reads refuse dedicated accounts, unsent calls, incomplete frames and oversized UTF-8', async (t) => {
  const dedicated = pool('7');
  const owner = dedicated.connect();
  assert.equal((await dedicated.link.catalog(binding, t.signal)).status, 503);
  assert.equal(owner.sent.length, 0);
  for (const frames of [
    [{ type: 'end' }],
    [{ type: 'chunk', data: 'x' }],
    [{ type: 'head', status: 200, sse: true }],
    [{ type: 'head', status: 503, sse: false }],
    [
      { type: 'head', status: 200, sse: false },
      { type: 'chunk', data: 'α'.repeat(4097) },
    ],
    [{ type: 'head', status: 200, sse: false }, { type: 'fail' }],
  ]) {
    const { link, connect, emit } = pool();
    const buyer = connect();
    assert.equal(
      (await link.catalog(binding, AbortSignal.abort())).status,
      503,
    );
    assert.equal(buyer.sent.length, 0);
    const result = link.catalog(binding, t.signal);
    for (const frame of frames) emit(buyer, 0, frame);
    assert.equal((await result).status, 503);
  }
});

void test('last reader disconnect sends exactly one catalog cancellation, late replies are ignored', async (t) => {
  const { link, connect, answer } = pool();
  const buyer = connect();
  const controller = new AbortController();
  const current = link.catalog(binding, controller.signal);
  controller.abort();
  assert.equal((await current).status, 503);
  assert.deepEqual(buyer.sent[1], { type: 'cancel', id: buyer.sent[0]?.id });
  const next = link.catalog(binding, t.signal);
  answer(buyer);
  answer(buyer, 2);
  assert.equal((await next).status, 200);
});

void test('bounded listing readers and a stalled host release only the catalog lane at the deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { link, connect, attach, answer } = pool();
  const buyer = connect();
  const chat = attach(link.call(randomUUID(), binding));
  const readers = Array.from({ length: 256 }, () =>
    link.catalog(binding, new AbortController().signal),
  );
  assert.equal((await link.catalog(binding, t.signal)).status, 429);
  assert.equal(buyer.sent.length, 1);
  t.mock.timers.tick(30_000);
  for (const reply of await Promise.all(readers))
    assert.equal(reply.status, 503);
  assert.deepEqual(buyer.sent[1], { id: buyer.sent[0]?.id, type: 'cancel' });
  const next = link.catalog(binding, t.signal);
  answer(buyer, 2);
  assert.equal((await next).status, 200);
  assert.equal(chat.readyState, 1);
});

void test('a receipt lookup uses its own places on a paid route and cannot carry a chat', () => {
  const seller = 'a'.repeat(64);
  const { link, attach } = pool('managed-' + seller);
  const buyer = attach(link.connect('managed-' + seller, 'native:2', binding));
  const call = (receipt: boolean) =>
    link.call(randomUUID(), binding, {
      catalog: false,
      receipt,
      busy: () => {},
    });
  const lookup = attach(call(true));
  attach(call(false));
  attach(call(false));
  assert.equal(call(false), undefined);
  for (let i = 1; i < 12; i++) attach(call(true));
  assert.equal(call(true), undefined);
  link.message(
    lookup,
    JSON.stringify({
      id: lookup.tag,
      type: 'request',
      command: 'chat',
      body: { requestId: randomUUID(), seller },
    }),
  );
  assert.equal(lookup.readyState, 3);
  assert.equal(buyer.sent.length, 0);
});
