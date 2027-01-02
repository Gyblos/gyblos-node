import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import * as bridge from '@gyblos/gateway/broker';
import * as host from '@gyblos/gateway/host';
import worker from '@gyblos/gateway/worker';

import { managedGateway } from './support/gateway-managed';

const binding = 'a'.repeat(43) + '=';
const seller = 'a'.repeat(64);
const account = 'managed-' + seller;
const identity = { account, capacity: 200 };
const receipt = () => ({ seller, requestId: randomUUID() });
const call = (id: string, command = 'chat', body: unknown = receipt()) =>
  JSON.stringify({ id, type: 'request', command, body });

void test('an authenticated HTTPS connector must advertise exactly the configured parallelism, independently of the shared buyer', async (t) => {
  const f = await managedGateway(t);
  const id = 'managed-' + f.seller.seller;
  const approved: Headers[] = [];
  const connect = (capacity?: string, key = f.seller.secret, name = id) =>
    worker.fetch(
      new Request(f.env.ORIGIN + '/internal/host', {
        headers: {
          upgrade: 'websocket',
          authorization: 'Bearer ' + key,
          'x-gyblos-account': name,
          ...(capacity !== undefined && { 'x-gyblos-capacity': capacity }),
        },
      }),
      {
        ...f.env,
        HOSTS: {
          getByName: (tag: string) => ({
            fetch: async (_url, init) => {
              assert.equal(tag, name);
              approved.push(new Headers(init.headers));
              return new Response('paired');
            },
          }),
        },
        ASSETS: { fetch: () => assert.fail('asset') },
        LOGIN_LIMITER: { limit: () => assert.fail('limited') },
      },
    );
  assert.equal((await connect('200')).status, 404);
  assert.equal((await connect()).status, 200);
  f.configure([{ ...f.seller, transport: 'https', capacity: 200 }]);
  for (const capacity of [undefined, '1', '0', '0200', '201', '200.0'])
    assert.equal((await connect(capacity)).status, 404);
  assert.equal((await connect('200', 'x'.repeat(64))).status, 404);
  assert.equal((await connect('200')).status, 200);
  assert.equal(approved.length, 2);
  assert.equal(approved[0]?.get('x-gyblos-capacity'), null);
  assert.equal(approved[1]?.get('x-gyblos-capacity'), '200');
  assert.equal(approved[1]?.get('x-gyblos-account'), id);
  for (const headers of approved) {
    assert.equal(headers.get('authorization'), null);
    assert.ok(!JSON.stringify([...headers]).includes(f.seller.secret));
  }
  const lease = approved[1]?.get('x-gyblos-binding');
  assert.ok(lease);
  assert.notEqual(lease, approved[0]?.get('x-gyblos-binding'));
  const rotated = 'z'.repeat(64);
  f.configure([
    { ...f.seller, secret: rotated, transport: 'https', capacity: 200 },
  ]);
  assert.equal((await connect('200', rotated)).status, 200);
  assert.notEqual(lease, approved[2]?.get('x-gyblos-binding'));
});

function local(profile: {
  account: string;
  capacity?: number;
  nativeCapacity?: number;
}) {
  const sent: string[] = [];
  const invocations: { command: string; signal: AbortSignal }[] = [];
  const pipe = host.receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      send: (text) => {
        sent.push(text);
      },
      terminate: () => assert.fail('terminated'),
    },
    async (command, _body, signal) => {
      invocations.push({ command, signal });
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      return Response.json({});
    },
    profile,
  );
  return { pipe, sent, invocations };
}
void test('the operator receiver enforces 200 merchant, 16 free, one default and 16 configured native turns with isolated cancellation', async () => {
  for (const [profile, limit] of [
    [identity, 200],
    [{ account: '7' }, 16],
    [{ account }, 1],
    [{ account, nativeCapacity: 16 }, 16],
    [{ account, capacity: 2 }, 2],
  ] as const) {
    const { pipe, sent, invocations } = local(profile);
    const first = randomUUID();
    pipe.receive(call(first));
    for (let n = 1; n < limit; n++) pipe.receive(call(randomUUID()));
    const excess = randomUUID();
    pipe.receive(call(excess));
    assert.equal(invocations.length, limit);
    await setImmediate();
    const types = sent.map((raw) => JSON.parse(raw).type);
    if (profile.account === '7') assert.deepEqual(types, ['fail']);
    else {
      assert.deepEqual(types, ['head', 'chunk', 'end']);
      assert.match(sent[1] ?? '', /gyblos_never_sent/);
      assert.ok(sent.every((raw) => raw.includes(excess)));
    }
    pipe.receive(JSON.stringify({ id: first, type: 'cancel' }));
    assert.ok(invocations[0]?.signal.aborted);
    assert.ok(invocations.slice(1).every((entry) => !entry.signal.aborted));
    pipe.cancel();
    assert.ok(invocations.every((entry) => entry.signal.aborted));
  }
  for (const profile of [
    { account: '7', capacity: 200 },
    { account: '7', nativeCapacity: 1 },
    { account, nativeCapacity: 0 },
    { account, nativeCapacity: 17 },
    { account, nativeCapacity: 2, capacity: 2 },
    { account: 'managed-wrong', capacity: 2 },
    { account, capacity: 201 },
    { account, capacity: 0 },
    { account, capacity: 1.5 },
  ])
    assert.throws(() => local(profile), /configuration_error/);
});
void test('only HTTPS merchant links dispatch a two-field seller and request reference', () => {
  const ref = receipt();
  for (const profile of [{ account: '7' }, { account }, identity]) {
    const { pipe, invocations } = local(profile);
    for (const body of [
      { ...ref, seller: 'b'.repeat(64) },
      { ...ref, requestId: 'bad' },
      { ...ref, chat: {} },
      null,
    ])
      pipe.receive(call(randomUUID(), 'receipt', body));
    assert.equal(invocations.length, 0);
    pipe.receive(call(randomUUID(), 'receipt', ref));
    assert.deepEqual(
      invocations.map((row) => row.command),
      profile === identity ? ['receipt'] : [],
    );
    pipe.cancel();
  }
  const { pipe, invocations } = local(identity);
  const id = randomUUID();
  pipe.receive(call(id, 'receipt', ref));
  pipe.receive(call(id, 'receipt', ref));
  pipe.receive(call(randomUUID(), 'start', {}));
  pipe.receive(
    JSON.stringify({
      id: randomUUID(),
      type: 'request',
      command: 'receipt',
      body: ref,
      extra: 1,
    }),
  );
  assert.equal(invocations.length, 1);
  pipe.cancel();
});

function relay() {
  const listeners = new Map<string, (event: { data: unknown }) => void>();
  const peer: bridge.BridgeSocket = {
    accept: () => {},
    close: () => {},
    send: () => {},
    on: (key, fn) => {
      listeners.set(key, fn);
    },
  };
  const id = randomUUID();
  const result = bridge.tunnel(
    peer,
    id,
    'receipt',
    receipt(),
    new AbortController().signal,
  );
  const emit = (body: Record<string, unknown>) =>
    listeners.get('message')?.({ data: JSON.stringify({ id, ...body }) });
  return { result, emit };
}
void test('receipt frames reject streaming or mixed envelopes and allow a bounded JSON response', async () => {
  for (const patch of [
    { sse: true },
    { command: 'chat' },
    { data: 'unexpected' },
  ]) {
    const { result, emit } = relay();
    emit({ type: 'head', status: 200, sse: false, ...patch });
    assert.equal((await result).status, 503);
  }
  const { result, emit } = relay();
  emit({ type: 'head', status: 200, sse: false });
  emit({ type: 'chunk', data: '{"approved":true}' });
  emit({ type: 'end' });
  assert.deepEqual(await (await result).json(), { approved: true });
  const oversize = relay();
  oversize.emit({ type: 'head', status: 200, sse: false });
  oversize.emit({ type: 'chunk', data: 'a'.repeat(8192) });
  oversize.emit({ type: 'chunk', data: 'x' });
  oversize.emit({ type: 'end' });
  await assert.rejects((await oversize.result).text());
});

class Port {
  readyState = 1;
  data: unknown;
  sent: string[] = [];
  constructor(readonly tag: string) {}
  close() {
    this.readyState = 3;
  }
  send(text: string) {
    this.sent.push(text);
  }
  serializeAttachment(value: unknown) {
    this.data = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.data);
  }
}
function durable(name: string) {
  const sockets: Port[] = [];
  const state = {
    id: { name },
    getTags: (peer: Port) => [peer.tag],
    getWebSockets: (tag?: string) =>
      sockets.filter((socket) => tag === undefined || socket.tag === tag),
  };
  const wake = () => new bridge.Connections(state);
  const join = (value: { tag: string; attachment: unknown } | undefined) => {
    assert.ok(value);
    const peer = new Port(value.tag);
    peer.serializeAttachment(value.attachment);
    sockets.push(peer);
    return peer;
  };
  return { wake, join };
}
void test('durable saturation survives hibernation and a dropped caller returns only one slot', () => {
  for (const [name, capacity, limit] of [
    [account, '200', 200],
    ['7', null, 16],
    [account, null, 1],
    [account, 'native:16', 16],
    [account, '3', 3],
  ] as const) {
    const { wake, join } = durable(name);
    const buyer = join(wake().connect(name, capacity, binding));
    const calls: Port[] = [];
    for (let index = 0; index < limit; index++)
      calls.push(join(wake().call(randomUUID(), binding)));
    assert.equal(wake().call(randomUUID(), binding), undefined);
    const first = calls[0];
    assert.ok(first);
    wake().message(first, call(first.tag));
    assert.equal(buyer.sent.length, 1);
    wake().close(first);
    assert.deepEqual(JSON.parse(buyer.sent[1] ?? ''), {
      type: 'cancel',
      id: first.tag,
    });
    join(wake().call(randomUUID(), binding));
    assert.equal(wake().call(randomUUID(), binding), undefined);
  }
});
void test('shared catalogs have a separate slot and cannot smuggle a second inference across wakeups', () => {
  const name = 'free-west';
  const { wake, join } = durable(name);
  join(wake().connect(name, null, binding, true));
  assert.equal(wake().call(randomUUID(), binding)?.maskScopes, true);
  const buyer = join(wake().connect(name, null, binding));
  assert.equal(wake().call(randomUUID(), binding)?.maskScopes, false);
  let busy = 0;
  const catalog = {
    catalog: true,
    busy: () => {
      busy++;
    },
  };
  const models = join(wake().call(randomUUID(), binding, catalog));
  wake().message(models, call(models.tag, 'models', {}));
  const chat = join(wake().call(randomUUID(), binding));
  wake().message(chat, call(chat.tag));
  assert.equal(wake().call(randomUUID(), binding, catalog), undefined);
  assert.equal(busy, 1);
  assert.equal(wake().call(randomUUID(), binding), undefined);
  assert.equal(buyer.sent.length, 2);
  wake().close(models);
  const invalid = join(wake().call(randomUUID(), binding, catalog));
  wake().message(invalid, call(invalid.tag));
  assert.equal(invalid.readyState, 3);
  assert.equal(buyer.sent.length, 3);
  assert.equal(wake().call(randomUUID(), binding), undefined);
  wake().close(chat);
  assert.ok(wake().call(randomUUID(), binding));
});
void test('a reconnect fences old buyer and caller frames and rejects duplicate dispatch after wake', () => {
  const { wake, join } = durable(account);
  assert.equal(wake().connect('7', '200', binding), undefined);
  assert.equal(wake().connect(account, '201', binding), undefined);
  for (const bad of ['native:1', 'native:02', 'native:17', 'https:2'])
    assert.equal(wake().connect(account, bad, binding), undefined);
  assert.equal(wake().call(randomUUID(), binding), undefined);
  const buyer = join(wake().connect(account, '200', binding));
  const one = join(wake().call(randomUUID(), binding));
  const message = call(one.tag, 'receipt');
  wake().message(one, message);
  wake().message(one, message);
  assert.equal(buyer.sent.length, 1);
  const second = join(wake().call(randomUUID(), binding));
  const replacement = join(wake().connect(account, '200', binding));
  const fresh = join(wake().call(randomUUID(), binding));
  wake().message(second, call(second.tag));
  wake().close(second);
  wake().close(buyer);
  wake().message(buyer, JSON.stringify({ id: fresh.tag, type: 'end' }));
  assert.equal(fresh.readyState, 1);
  assert.deepEqual(fresh.sent, []);
  assert.deepEqual(replacement.sent, []);
  wake().message(fresh, call(fresh.tag, 'receipt'));
  assert.equal(replacement.sent.length, 1);
  wake().message(
    replacement,
    JSON.stringify({ id: fresh.tag, type: 'head', status: 200, sse: false }),
  );
  assert.equal(fresh.sent.length, 1);
});
void test('durable free and native bridges reject two-field receipts and unauthorized capacities', () => {
  for (const id of ['7', account]) {
    const { wake, join } = durable(id);
    if (id === '7') assert.equal(wake().connect(id, '200', binding), undefined);
    const buyer = join(wake().connect(id, null, binding));
    const port = join(wake().call(randomUUID(), binding));
    wake().message(port, call(port.tag, 'receipt'));
    assert.deepEqual(buyer.sent, []);
  }
});

void test('a rotated or missing buyer attachment cannot dispatch to an older hibernated connector', () => {
  const { wake, join } = durable(account);
  const paired = join(wake().connect(account, '200', binding));
  assert.equal(wake().call(randomUUID(), 'b'.repeat(43) + '='), undefined);
  assert.equal(wake().call(randomUUID(), null), undefined);
  paired.data = undefined;
  assert.equal(wake().call(randomUUID(), binding), undefined);
  assert.equal(paired.readyState, 3);
});
void test('a missing receipt connector carries no evidence of the original inference payment', async (t) => {
  const f = await managedGateway(t);
  f.configure([{ ...f.seller, transport: 'https', capacity: 2 }]);
  const bindings: Headers[] = [];
  const port = bridge.bridgePort(
    {
      getByName: () => ({
        fetch: async (_url, init) => {
          bindings.push(new Headers(init.headers));
          return new Response(null, { status: 503 });
        },
      }),
    },
    f.env,
  );
  const source = { id: account, login: account, secret: f.seller.secret };
  const signal = new AbortController().signal;
  const result = await port(source, 'receipt', receipt(), signal);
  assert.equal(result.status, 503);
  assert.doesNotMatch(await result.text(), /gyblos_never_sent/);
  const inference = await port(source, 'chat', receipt(), signal);
  assert.match(await inference.text(), /gyblos_never_sent/);
  const first = bindings[0]?.get('x-gyblos-binding');
  assert.ok(first);
  assert.equal(bindings[1]?.get('x-gyblos-binding'), first);
  f.configure([{ ...f.seller, transport: 'https', capacity: 3 }]);
  await port(source, 'receipt', receipt(), signal);
  assert.notEqual(bindings[2]?.get('x-gyblos-binding'), first);
  f.configure([
    { ...f.seller, secret: 'Z'.repeat(64), transport: 'https', capacity: 2 },
  ]);
  await port(source, 'receipt', receipt(), signal);
  const rotated = bindings[3]?.get('x-gyblos-binding');
  assert.ok(rotated);
  assert.notEqual(rotated, first);
});
