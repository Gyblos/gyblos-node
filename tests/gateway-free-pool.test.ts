import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { bridgePort, type Channels } from '@gyblos/gateway/broker';
import { record } from '@gyblos/gateway/contract';
import type { GatewayPorts } from '@gyblos/gateway/edge';
import { receiver } from '@gyblos/gateway/host';
import worker from '@gyblos/gateway/worker';

import { asMap, sampleChat } from './support/gateway';
import { openGateway, sharedSlot } from './support/gateway-open';

async function pool(
  t: TestContext,
  mode: 'busy' | 'offline' | 'lost' | 'available',
  scoped = false,
) {
  let bridge: GatewayPorts['bridge'];
  const f = await openGateway(t, (...args) => bridge(...args));
  f.env.SHARED_BUYERS = JSON.stringify([
    f.slot,
    sharedSlot('free-b'),
    { ...sharedSlot('free-c'), models: ['other'] },
  ]);
  const slots: string[] = [];
  const sent: string[] = [];
  bridge = bridgePort(
    {
      getByName(name) {
        slots.push(name);
        return {
          fetch: async () => {
            if (mode === 'offline') throw Error('offline');
            if (mode === 'busy' || (mode === 'available' && slots.length === 1))
              return new Response(null, { status: 429 });
            const peer = Object.assign(new EventTarget(), {
              accept: () => {},
              close: () => {},
              send: (raw: string) => {
                sent.push(raw);
                if (mode === 'lost') throw Error('delivery unknown');
                const item: unknown = JSON.parse(raw);
                assert.ok(item && typeof item === 'object' && 'id' in item);
                function emit(data: unknown) {
                  peer.dispatchEvent(
                    new MessageEvent('message', { data: JSON.stringify(data) }),
                  );
                }
                const { id } = item;
                emit({ id, type: 'head', status: 200, sse: false });
                emit({
                  id,
                  type: 'chunk',
                  data: JSON.stringify({
                    choices: [],
                    usage: { prompt_tokens: 1, completion_tokens: 2 },
                  }),
                });
                emit({ id, type: 'end' });
              },
            });
            const response = new Response(null);
            if (scoped) response.headers.set('x-gyblos-mask-scopes', '1');
            return Object.defineProperty(response, 'webSocket', {
              value: peer,
            });
          },
        };
      },
    },
    f.env,
  );
  return { f, slots, sent };
}

void test('the bridge sends opaque mask scopes to supporting hosts only', async (t) => {
  for (const supported of [false, true]) {
    const { f, sent } = await pool(t, 'available', supported);
    const actor = await f.join(491);
    assert.equal((await actor.chat()).status, 200);
    const message: unknown = JSON.parse(sent[0] ?? '');
    assert.ok(record(message));
    if (supported) {
      assert.equal(typeof message.maskScope, 'string');
      assert.notEqual(message.maskScope, actor.keyId);
    } else assert.ok(!('maskScope' in message));
    assert.deepEqual(message.body, { ...sampleChat, max_tokens: 512 });
    assert.ok(!sent[0]?.includes(actor.secret));
  }
});

for (const [mode, status, hops, requests] of [
  ['busy', 429, 2, 0],
  ['offline', 503, 2, 0],
  ['lost', 503, 1, 1],
  ['available', 200, 2, 1],
] as const) {
  void test(
    'free buyer admission only switches slots before dispatch: ' + mode,
    async (t) => {
      const { f, slots, sent } = await pool(t, mode);
      const a = await f.join(142);
      const reply = await a.chat();
      assert.equal(reply.status, status);
      assert.equal(slots.length, hops);
      assert.equal(new Set(slots).size, hops);
      assert.ok(!slots.includes('free-c'));
      assert.deepEqual(
        sent.map((raw) => {
          const frame: unknown = JSON.parse(raw);
          assert.ok(frame && typeof frame === 'object' && 'type' in frame);
          return frame.type;
        }),
        mode === 'lost' ? ['request', 'cancel'] : requests ? ['request'] : [],
      );
      const summary = await asMap(await a.consoleCall('summary'));
      assert.ok(Array.isArray(summary.recent));
      assert.equal(summary.recent.length, 1);
    },
  );
}

void test('shared receiver exposes only model list and chat with one active call per slot', () => {
  const calls: string[] = [];
  const pipe = receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      terminate: () => assert.fail(),
      send: () => {},
    },
    async (command, _body, signal) => {
      calls.push(command);
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      return Response.json({});
    },
    { account: 'free-west' },
  );
  try {
    for (const command of [
      'claim',
      'trial',
      'start',
      'poll',
      'receipt',
      'chat',
      'chat',
      'models',
      'models',
    ])
      pipe.receive(
        JSON.stringify({
          id: crypto.randomUUID(),
          type: 'request',
          command,
          body: sampleChat,
        }),
      );
    assert.deepEqual(calls, ['chat', 'models']);
  } finally {
    pipe.cancel();
  }
});

void test('losing operator access never prompts the caller to sign in as the operator', async (t) => {
  const f = await openGateway(t, async () =>
    Response.json({}, { status: 401 }),
  );
  const a = await f.join(841);
  const list = await asMap(await a.api('models'));
  assert.equal(list.connected, false);
  assert.equal(list.loginRequired, false);
  assert.deepEqual(list.data, []);
  const chat = await a.chat();
  assert.equal(chat.status, 503);
  assert.doesNotMatch(await chat.text(), /login|session|sign.in/i);
});

async function streamingPool(t: TestContext) {
  const live = new Map<string, (() => void) | undefined>();
  const stopped: string[] = [];
  let port: GatewayPorts['bridge'];
  const f = await openGateway(t, (...args) => port(...args));
  f.env.SHARED_BUYERS = JSON.stringify([f.slot, sharedSlot('free-b')]);
  const hosts: Channels = {
    getByName(name) {
      return {
        fetch: async () => {
          if (live.has(name)) return new Response(null, { status: 429 });
          live.set(name, undefined);
          const peer = Object.assign(new EventTarget(), {
            accept: () => {},
            close: () => live.delete(name),
            send: (raw: string) => {
              const frame: unknown = JSON.parse(raw);
              assert.ok(
                frame &&
                  typeof frame === 'object' &&
                  'id' in frame &&
                  'type' in frame,
              );
              if (frame.type === 'cancel') {
                stopped.push(name);
                return;
              }
              const emit = (data: unknown) =>
                peer.dispatchEvent(
                  new MessageEvent('message', { data: JSON.stringify(data) }),
                );
              emit({ id: frame.id, type: 'head', status: 200, sse: true });
              live.set(name, () => {
                emit({
                  id: frame.id,
                  type: 'chunk',
                  data: 'data: {"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
                });
                emit({ id: frame.id, type: 'end' });
              });
              emit({
                id: frame.id,
                type: 'chunk',
                data:
                  'data: ' +
                  JSON.stringify({
                    choices: [{ delta: { content: 'stream' } }],
                  }) +
                  '\n\n',
              });
            },
          });
          return Object.defineProperty(new Response(null), 'webSocket', {
            value: peer,
          });
        },
      };
    },
  };
  port = bridgePort(hosts, f.env);
  return { f, live, stopped, hosts };
}

void test('disconnecting before consuming a buffered free stream finalizes it for the right owner', async (t) => {
  const { f, live, stopped, hosts } = await streamingPool(t);
  const actor = await f.join(949);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const jobs: Promise<unknown>[] = [];
  const response = await worker.fetch(
    new Request(f.env.API_ORIGIN + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + actor.secret,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ...sampleChat, stream: true }),
      signal: controller.signal,
    }),
    {
      ...f.env,
      HOSTS: hosts,
      LOGIN_LIMITER: { limit: async () => assert.fail('no OAuth callback') },
      ASSETS: { fetch: async () => assert.fail('no assets') },
    },
    {
      props: {},
      passThroughOnException: () => assert.fail('unexpected passthrough'),
      waitUntil: (job: Promise<unknown>) => jobs.push(job),
    },
  );
  t.after(async () => {
    await response.body?.cancel().catch(() => {});
  });
  assert.equal(response.status, 200);
  assert.equal(live.size, 1);
  controller.abort();
  assert.equal(live.size, 0);
  assert.equal(stopped.length, 1);
  assert.equal(jobs.length, 1);
  await Promise.all(jobs);
  const summary = await asMap(await actor.consoleCall('summary'));
  assert.ok(Array.isArray(summary.recent));
  assert.equal(summary.recent.length, 1);
  assert.equal(summary.recent[0]?.keyId, actor.keyId);
  assert.equal(summary.recent[0]?.status, 'cancelled');
});

void test('cancelling a free stream only releases its own account and buyer slot', async (t) => {
  const { f, live, stopped } = await streamingPool(t);
  const first = await f.join(933);
  const second = await f.join(934);
  const input = { ...sampleChat, stream: true };
  const [left, right] = await Promise.all([
    first.chat(input),
    second.chat(input),
  ]);
  t.after(async () => {
    await left.body?.cancel();
    if (!right.bodyUsed) await right.body?.cancel();
  });
  assert.equal(left.status, 200);
  assert.equal(right.status, 200);
  assert.equal(live.size, 2);
  assert.equal((await second.chat(input)).status, 429);
  await left.body?.cancel();
  assert.equal(stopped.length, 1);
  assert.equal(live.size, 1);
  assert.ok(!live.has(stopped[0] ?? ''));
  const [complete] = live.values();
  assert.ok(complete);
  assert.equal(
    (await first.consoleCall('keys/revoke', { id: first.keyId })).status,
    200,
  );
  assert.equal((await first.chat(input)).status, 401);
  const next = await second.chat(input);
  t.after(async () => {
    await next.body?.cancel();
  });
  assert.equal(next.status, 200);
  assert.equal(live.size, 2);
  const summary = await asMap(await first.consoleCall('summary'));
  assert.ok(Array.isArray(summary.recent));
  assert.equal(summary.recent.length, 1);
  assert.equal(summary.recent[0]?.status, 'cancelled');
  complete();
  assert.match(await right.text(), /data: \[DONE\]/);
  assert.equal(live.size, 1);
  await next.body?.cancel();
  assert.equal(live.size, 0);
  assert.equal(stopped.length, 2);
  const other = await asMap(await second.consoleCall('summary'));
  assert.ok(Array.isArray(other.recent));
  const completed = other.recent
    .filter(record)
    .filter((row) => row.status === 'ok');
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.keyId, second.keyId);
  assert.equal(completed[0]?.input, 7);
  assert.equal(completed[0]?.output, 3);
  assert.equal(completed[0]?.heldMicros, 0);
  assert.equal(completed[0]?.costMicros, null);
  assert.ok(!JSON.stringify(other).includes(first.keyId));
});
