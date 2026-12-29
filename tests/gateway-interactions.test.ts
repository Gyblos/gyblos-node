import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACTION,
  captureArrival,
  createInteractions,
  withdrawalChannel,
} from '@gyblos/gateway/interactions';
import { EVENT, parseBatch } from '@gyblos/sdk-analytics/browser';

import { latch } from './support/desktop-stream';

void test('console emits only bounded dimensions after opt-in and aborts in-flight delivery on withdrawal', async () => {
  const requests: Request[] = [];
  const client = createInteractions(
    'account-scope',
    async (request) => {
      requests.push(request);
      return Response.json({ ok: true });
    },
    'https://console.example',
  );
  client.login();
  await client.flush();
  assert.equal(requests.length, 0);
  client.allow('signed-choice');
  client.action(ACTION.DASHBOARD);
  client.copy('Python');
  client.topup();
  client.order('card', 2456);
  await client.flush();
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.ok(request);
  assert.equal(request.headers.get('x-gyblos-workspace'), 'account-scope');
  assert.equal(
    request.headers.get('x-gyblos-consent-revision'),
    'signed-choice',
  );
  assert.equal(
    request.url,
    'https://console.example/api/console/analytics/events',
  );
  assert.equal(request.keepalive, true);
  const body = await request.text();
  assert.ok(!body.includes('signed-choice'));
  assert.ok(!body.includes(':2456,') && !body.includes('account-scope'));
  assert.deepEqual(
    parseBatch(body, Date.now())?.map((item) => item.name),
    [EVENT.ACTION, EVENT.COPY, EVENT.TOPUP, EVENT.ACTION, EVENT.ACTION],
  );
  client.withdraw();
  client.login();
  await client.flush();
  assert.equal(requests.length, 1);
});
void test(
  'blocked or unavailable browser messaging cannot break consent changes or console startup',
  { timeout: 3000 },
  async (t) => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      'BroadcastChannel',
    );
    assert.ok(original);
    t.after(() => {
      Object.defineProperty(globalThis, 'BroadcastChannel', original);
    });
    const delivered = latch();
    const listener = withdrawalChannel(() => delivered.resolve());
    t.after(() => listener?.close());
    const broadcast = withdrawalChannel();
    t.after(() => broadcast?.close());
    assert.ok(listener && broadcast);
    broadcast.notify();
    await delivered.promise;
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      get() {
        throw Error('blocked-canary');
      },
    });
    assert.doesNotThrow(() => withdrawalChannel(() => {}));
    assert.doesNotThrow(() => withdrawalChannel()?.notify());
  },
);

void test('a landing ticket is removed before consent and can be emitted once only with explicit console consent', async () => {
  const requests: Request[] = [];
  const client = createInteractions(
    undefined,
    async (request) => {
      requests.push(request);
      return Response.json({ ok: true });
    },
    'https://console.example',
  );
  const ticket = crypto.randomUUID();
  let cleared = 0;
  const clear = () => {
    cleared++;
  };
  captureArrival('#other', clear);
  captureArrival('#gyblos-v1=bad-canary', clear);
  captureArrival('#gyblos-v1=' + ticket, clear);
  assert.equal(cleared, 2);
  await client.flush();
  assert.equal(requests.length, 0);
  client.allow('anonymous-choice');
  client.allow('anonymous-choice');
  await client.flush();
  assert.equal(requests.length, 1);
  const sent = requests.at(0);
  assert.ok(sent);
  assert.equal(
    sent.headers.get('x-gyblos-consent-revision'),
    'anonymous-choice',
  );
  const events = parseBatch(await sent.text(), Date.now());
  assert.deepEqual(
    events?.map((item) => item.properties),
    [{ ticket }],
  );
  assert.equal(events?.[0]?.name, 'landing_arrived');
  captureArrival('#gyblos-v1=' + ticket, clear);
  client.withdraw();
  client.allow('anonymous-choice');
  await client.flush();
  assert.equal(requests.length, 1);
  captureArrival('#gyblos-v1=' + ticket, () => {
    throw Error('history unavailable');
  });
  client.allow('anonymous-choice');
  await client.flush();
  assert.equal(requests.length, 1);
});

void test('changing the displayed visit drops queued clicks before a fresh delivery', async () => {
  const sent: Request[] = [];
  const client = createInteractions(
    undefined,
    async (request) => {
      sent.push(request);
      return Response.json({ ok: true });
    },
    'https://console.example',
  );
  client.allow('first');
  client.login();
  client.allow('second');
  await client.flush();
  assert.equal(sent.length, 0);
  client.login();
  await client.flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.headers.get('x-gyblos-consent-revision'), 'second');
  client.allow(undefined);
  client.login();
  await client.flush();
  assert.equal(sent.length, 1);
});
