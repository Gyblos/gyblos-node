import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';

import { listing, managedGateway, paidInput } from './support/gateway-managed';

void test('managed bridge credentials cannot sign in to a workspace or another buyer', async (t) => {
  const f = await managedGateway(t);
  const { seller } = f;
  const id = 'managed-' + seller.seller;
  const invited: unknown = JSON.parse(f.env.ACCOUNTS);
  assert.ok(Array.isArray(invited));
  const pilot = invited.filter(record)[0];
  assert.ok(pilot && typeof pilot.secret === 'string');
  const selected: string[] = [];
  function connect(name: string, key: string) {
    return worker.fetch(
      new Request(f.env.ORIGIN + '/internal/host', {
        headers: {
          upgrade: 'websocket',
          'x-gyblos-account': name,
          authorization: 'Bearer ' + key,
        },
      }),
      {
        ...f.env,
        HOSTS: {
          getByName: (value: string) => ({
            fetch: async () => {
              selected.push(value);
              return new Response('paired');
            },
          }),
        },
        ASSETS: { fetch: () => assert.fail('asset') },
        LOGIN_LIMITER: { limit: () => assert.fail('limited') },
      },
    );
  }
  assert.equal((await connect(id, pilot.secret)).status, 404);
  assert.equal((await connect('7', seller.secret)).status, 404);
  assert.equal((await connect(id, seller.secret)).status, 200);
  assert.deepEqual(selected, [id]);
  f.configure([{ ...seller, secret: pilot.secret }]);
  assert.notEqual((await connect(id, pilot.secret)).status, 200);
  assert.equal((await connect('7', pilot.secret)).status, 200);
  assert.equal(
    (await f.request('/api/console/device', { login: id })).status,
    403,
  );
});
void test('a managed alias never pools inconsistent prices or silently overbooks a native seller', async (t) => {
  const f = await managedGateway(t);
  const key = await f.spend();
  await f.fund();
  const other = listing('first', f.other.seller);
  const model = other.models[0];
  assert.ok(model);
  for (const config of [
    [f.seller, { ...other, models: [{ ...model, inputAtomicPerMtok: '0' }] }],
    [{ ...f.seller, capacity: 2 }],
    [{ ...f.seller, capacity: 201, transport: 'https' }],
    [
      {
        ...f.seller,
        transport: 'https',
        models: [model, { ...model, alias: 'unserved' }],
      },
    ],
    [f.seller, { ...other, secret: f.seller.secret }],
    [f.seller, f.seller],
  ]) {
    f.configure(config);
    assert.equal((await f.post(key)).status, 503);
    assert.equal(f.calls.length, 0);
  }
  assert.equal((await f.balance()).heldMicros, 0);
});
void test('the bounded seller draw includes the last eligible seller and session affinity skips the draw', async (t) => {
  const f = await managedGateway(t);
  const sellers = [
    f.seller,
    listing('first', f.other.seller),
    listing('first', 'c'.repeat(64)),
  ];
  f.configure(sellers);
  await f.fund();
  const key = await f.spend();
  const draw = t.mock.method(nodeCrypto, 'randomInt', () => sellers.length - 1);
  assert.equal((await f.post(key)).status, 200);
  assert.deepEqual(draw.mock.calls[0]?.arguments, [sellers.length]);
  assert.equal(f.calls[0]?.id, 'managed-' + sellers.at(-1)!.seller);
  const headers = { 'x-gyblos-session': 'conversation' };
  for (let i = 0; i < 2; i++)
    assert.equal((await f.post(key, paidInput, headers)).status, 200);
  assert.equal(f.calls[1]?.id, f.calls[2]?.id);
  assert.equal(draw.mock.callCount(), 1);
});

void test('a browser confirms a cap before spending, even across a rate change', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const play = (max: string) =>
    f.app.request(
      f.env.ORIGIN + '/api/console/chat',
      {
        method: 'POST',
        headers: {
          cookie: f.cookie,
          'content-type': 'application/json',
          origin: f.env.ORIGIN,
          'x-gyblos-workspace': '7',
          'x-gyblos-console': '1',
          'x-gyblos-max-charge-micros': max,
        },
        body: JSON.stringify(paidInput),
      },
      f.env,
    );
  assert.equal((await play('501999')).status, 403);
  assert.equal((await play('NaN')).status, 403);
  assert.equal((await play('502000')).status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, 4_999_800);
});
void test('oversized merchant messages or tools never occupy an HTTPS buyer or create a credit hold', async (t) => {
  const f = await managedGateway(t);
  f.configure([{ ...f.seller, transport: 'https', capacity: 2 }]);
  await f.fund();
  const key = await f.spend();
  const large = '字'.repeat(17000);
  for (const extra of [
    { messages: [{ role: 'user', content: large }] },
    {
      tools: [
        {
          type: 'function',
          function: { name: 'f', parameters: { description: large } },
        },
      ],
    },
    {
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'f', schema: { description: large } },
      },
    },
  ]) {
    const response = await f.post(key, { ...paidInput, ...extra });
    assert.equal(response.status, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.entries()).length, 1);
  assert.equal((await f.balance()).heldMicros, 0);
  f.configure([f.seller]);
  assert.equal((await f.post(key)).status, 200);
});

void test('managed chat validates inference options before a hold while other users can proceed', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.spend();
  const invalid = await Promise.all(
    [
      { temperature: {} },
      { tools: 42 },
      { top_p: 'high' },
      { response_format: { type: 'json_schema' } },
      { tool_choice: 'required' },
      { stream_options: { include_usage: true } },
      { messages: [{ role: 'tool', content: 'unknown' }] },
    ].map((patch) => f.post(key, { ...paidInput, ...patch })),
  );
  assert.ok(invalid.every((reply) => reply.status === 400));
  assert.equal(f.calls.length, 0);
  assert.equal((await f.entries()).length, 1);
  assert.equal((await f.balance()).heldMicros, 0);
  const real = await f.post(key, { ...paidInput, temperature: 0, top_p: 0.9 });
  assert.equal(real.status, 200);
  assert.equal(f.calls.length, 1);
});
