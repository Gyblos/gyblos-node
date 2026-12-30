import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { bridgePort, buyerAccess, pairBuyer } from '@gyblos/gateway/broker';
import { managedBuyer, receiver } from '@gyblos/gateway/host';

import { batchDeferred } from './support/batch-deferred';
import { managedGateway, paidReply } from './support/gateway-managed';
import { ask, options, seller } from './support/gateway-managed-buyer';

const account = 'managed-' + seller;

void test('the native connector defaults to one turn and requires a canonical width within the seller limit', () => {
  const config = options();
  assert.equal(managedBuyer(config).nativeCapacity, 1);
  for (const capacity of [1, 2, 16])
    assert.equal(
      managedBuyer({ ...config, GATEWAY_MANAGED_CAPACITY: String(capacity) })
        .nativeCapacity,
      capacity,
    );
  for (const value of [
    '',
    '0',
    '01',
    '+2',
    '-1',
    '2.0',
    ' 3',
    '1e1',
    '17',
    '200',
    'native:2',
  ])
    assert.throws(
      () => managedBuyer({ ...config, GATEWAY_MANAGED_CAPACITY: value }),
      /configuration_error/,
    );
});

void test('native links accept only the full bound receipt request and HTTPS links reject it', () => {
  const { chat, ...request } = ask();
  const body = { ...request, model: chat.model };
  for (const profile of [
    { account },
    { account, nativeCapacity: 2 },
    { account, capacity: 2 },
    { account: '7' },
  ]) {
    const tasks: string[] = [];
    const pipe = receiver(
      {
        readyState: 1,
        bufferedAmount: 0,
        send: () => {},
        terminate: () => assert.fail('terminated'),
      },
      async (command) => {
        tasks.push(command);
        return Response.json({});
      },
      profile,
    );
    for (const candidate of [
      { ...request, chat },
      { ...body, extra: 1 },
      { ...body, seller: 'b'.repeat(64) },
      { ...body, requestId: 'bad' },
      body,
    ])
      pipe.receive(
        JSON.stringify({
          id: randomUUID(),
          type: 'request',
          command: 'receipt',
          body: candidate,
        }),
      );
    assert.deepEqual(
      tasks,
      profile.account === account && !('capacity' in profile)
        ? ['receipt']
        : [],
    );
    pipe.cancel();
  }
});

void test('the Worker binds native width and transport to authenticated dispatch, including receipt recovery', async (t) => {
  const f = await managedGateway(t);
  const source = { id: account, login: account, secret: f.seller.secret };
  const token = 'Bearer ' + source.secret;
  const access = (width: string | null) =>
    buyerAccess(f.env.ACCOUNTS, account, token, f.env, width);
  const history: Headers[] = [];
  const channels = {
    getByName: () => ({
      fetch: async (_url: string, init: RequestInit) => {
        history.push(new Headers(init.headers));
        return new Response(null, { status: 503 });
      },
    }),
  };
  const port = bridgePort(channels, f.env);
  const signal = new AbortController().signal;
  const binding = () => history.at(-1)?.get('x-gyblos-binding');
  assert.equal(await access(null), account);
  assert.equal(await access('native:2'), undefined);
  await port(source, 'receipt', {}, signal);
  const old = binding();
  assert.ok(old);
  f.configure([{ ...f.seller, transport: 'native', capacity: 2 }]);
  for (const other of [
    null,
    '2',
    'native:3',
    'native:02',
    'native:2.0',
    'native:17',
    'https:2',
  ])
    assert.equal(await access(other), undefined);
  assert.equal(await access('native:2'), account);
  await pairBuyer(channels, account, 'native:2', token);
  const expected = binding();
  assert.ok(expected);
  assert.notEqual(expected, old);
  assert.equal(history.at(-1)?.get('x-gyblos-capacity'), 'native:2');
  for (const command of ['receipt', 'chat'] as const) {
    await port(source, command, {}, signal);
    assert.equal(binding(), expected);
  }
  f.configure([{ ...f.seller, transport: 'https', capacity: 2 }]);
  assert.equal(await access('native:2'), undefined);
  await port(source, 'chat', {}, signal);
  assert.notEqual(binding(), expected);
  f.configure([{ ...f.seller, transport: 'native', capacity: 16 }]);
  assert.equal(await access('native:16'), account);
  await port(source, 'chat', {}, signal);
  assert.notEqual(binding(), expected);
  f.configure([{ ...f.seller, transport: 'native', capacity: 17 }]);
  await assert.rejects(access('native:17'));
});

void test(
  'two keys settle independent calls in reverse order on an explicitly parallel native route',
  { timeout: 15000 },
  async (t) => {
    const admitted = batchDeferred<void>();
    const release = batchDeferred<void>();
    let firstCall = true;
    const f = await managedGateway(t, async () => {
      if (firstCall) {
        firstCall = false;
        admitted.resolve();
        await release.promise;
      }
      return Response.json(paidReply());
    });
    f.configure([{ ...f.seller, transport: 'native', capacity: 2 }]);
    await f.fund();
    const firstKey = await f.spend();
    const secondKey = await f.spend();
    const first = f.post(firstKey);
    let second: Response;
    try {
      assert.equal(await Promise.race([admitted.promise, first]), undefined);
      second = await f.post(secondKey);
      assert.equal(second.status, 200);
      assert.deepEqual(
        f.calls.map((row) => row.id),
        [account, account],
      );
      assert.equal((await f.balance()).heldMicros, 502000);
    } finally {
      release.resolve();
    }
    const delayed = await first;
    assert.equal(delayed.status, 200);
    assert.notEqual(
      delayed.headers.get('x-request-id'),
      second.headers.get('x-request-id'),
    );
    const balance = await f.balance();
    assert.equal(balance.heldMicros, 0);
    assert.equal(balance.availableMicros, 4_999_600);
  },
);
