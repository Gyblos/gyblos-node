import assert from 'node:assert/strict';
import test from 'node:test';

import { RPC_PROXY_CODES as CODE } from '@gyblos/config/rpc-proxy';
import type { BudgetTake } from '@gyblos/rpc-proxy/app';

import {
  accountId,
  fixture,
  nodeId,
  single,
} from './support/rpc-proxy-fixture';
import {
  depositWire,
  PROGRAMS,
  send,
  wireCalling,
} from './support/rpc-proxy-transactions';

function counting() {
  const keys: string[] = [];
  return {
    keys,
    limiter: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: true };
      },
    },
  };
}

void test('an access token meant for sellers is refused with no provider call', async () => {
  const { app, calls, accessToken, call } = fixture();
  const response = await app().fetch(
    call(single('getSlot'), { auth: await accessToken() }),
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: CODE.UNAUTHORIZED });
  assert.equal(calls.length, 0);
});

void test('every call in a batch takes one slot from the IP and the node limits', async () => {
  const { app, call, token } = fixture();
  const ip = counting();
  const node = counting();
  const batch = Array.from({ length: 5 }, (_, id) => ({
    ...single('getSlot'),
    id,
  }));
  const response = await app({
    limiters: { ip: ip.limiter, node: node.limiter },
  }).fetch(call(batch, { auth: await token() }));
  assert.equal(response.status, 200);
  assert.equal(ip.keys.length, 5);
  assert.deepEqual(
    node.keys,
    Array.from({ length: 5 }, () => nodeId),
  );
});

void test('a batch the node limit cannot cover in full is refused with no provider call', async () => {
  const { app, call, calls, token, deps } = fixture();
  let left = 3;
  const node = {
    limit: async () => ({ success: left-- > 0 }),
  };
  const batch = Array.from({ length: 5 }, (_, id) => ({
    ...single('getSlot'),
    id,
  }));
  const response = await app({
    limiters: { ip: deps.limiters.ip, node },
  }).fetch(call(batch, { auth: await token() }));
  assert.equal(response.status, 429);
  assert.equal(calls.length, 0);
});

void test('the daily budget is taken for the token account with its daily share', async () => {
  const { app, call, token } = fixture();
  const takes: BudgetTake[] = [];
  const response = await app({
    budget: {
      take: async (request) => {
        takes.push(request);
        return true;
      },
    },
  }).fetch(
    call([single('getSlot', 1), single('getSlot', 2)], { auth: await token() }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(takes, [
    {
      day: '2027-01-15',
      amount: 2,
      cap: 1000,
      account: accountId,
      accountCap: 100,
    },
  ]);
});

void test('a Gyblos deposit or withdrawal is relayed', async () => {
  const { app, call, calls, token } = fixture();
  for (const wire of [
    await depositWire(),
    await wireCalling([PROGRAMS.associatedToken, PROGRAMS.paymentChannels]),
  ]) {
    const response = await app().fetch(
      call(send(wire), { auth: await token() }),
    );
    assert.equal(response.status, 200);
  }
  assert.equal(calls.length, 2);
});

void test('a transaction that is not a Gyblos payment is refused before the provider', async () => {
  const { app, call, calls, token } = fixture();
  const deposit = await depositWire();
  const bytes = Buffer.from(deposit, 'base64');
  for (const payload of [
    send(await wireCalling([PROGRAMS.system])),
    send(await wireCalling([PROGRAMS.token])),
    send(await wireCalling([PROGRAMS.associatedToken])),
    send(await wireCalling([PROGRAMS.paymentChannels, PROGRAMS.system])),
    { ...send(deposit), params: [deposit] },
    send(deposit, { encoding: 'base58' }),
    send(deposit, 'base64'),
    send(Buffer.concat([bytes, Buffer.of(0)]).toString('base64')),
    send(bytes.subarray(0, bytes.length - 1).toString('base64')),
    send('not base64!'),
    send(42),
    { jsonrpc: '2.0', id: 9, method: 'sendTransaction' },
    { ...send(deposit), params: [deposit, { encoding: 'base64' }, {}] },
  ]) {
    const response = await app().fetch(call(payload, { auth: await token() }));
    assert.equal(response.status, 403, JSON.stringify(payload).slice(0, 80));
    assert.deepEqual(await response.json(), { error: CODE.METHOD_DENIED });
  }
  assert.equal(calls.length, 0);
});

void test('a call with any key beyond jsonrpc, id, method and params is refused with no provider call', async () => {
  const { app, call, calls, token } = fixture();
  const deposit = await depositWire();
  const other = await wireCalling([PROGRAMS.system]);
  for (const payload of [
    { ...single('getBalance'), Method: 'sendTransaction' },
    { ...send(deposit), PARAMS: [other, { encoding: 'base64' }] },
    [single('getSlot', 1), { ...single('getSlot', 2), extra: true }],
  ]) {
    const response = await app().fetch(call(payload, { auth: await token() }));
    assert.equal(response.status, 400, JSON.stringify(payload).slice(0, 80));
    assert.deepEqual(await response.json(), { error: CODE.INVALID });
  }
  assert.equal(calls.length, 0);
});

void test('a transaction in non-canonical base64 is refused', async () => {
  const { app, call, calls, token } = fixture();
  const wire = await wireCalling([
    PROGRAMS.associatedToken,
    PROGRAMS.paymentChannels,
    PROGRAMS.paymentChannels,
  ]);
  assert.match(wire, /[^=]=$/u);
  const accepted = await app().fetch(call(send(wire), { auth: await token() }));
  assert.equal(accepted.status, 200);
  for (const variant of [wire.slice(0, -1), `${wire}=`]) {
    const response = await app().fetch(
      call(send(variant), { auth: await token() }),
    );
    assert.equal(response.status, 403, variant.slice(-4));
  }
  assert.equal(calls.length, 1);
});

void test('a node over its limit is refused before the body is read', async () => {
  const { app, call, calls, token, deps } = fixture();
  const node = counting();
  const refused = {
    limit: async ({ key }: { key: string }) => (
      node.limiter.limit({ key }),
      { success: false }
    ),
  };
  for (const options of [
    { text: '{not json' },
    { text: JSON.stringify(single('getProgramAccounts')) },
  ]) {
    const response = await app({
      limiters: { ip: deps.limiters.ip, node: refused },
    }).fetch(call(undefined, { auth: await token(), ...options }));
    assert.equal(response.status, 429);
  }
  assert.equal(node.keys.length, 2);
  assert.equal(calls.length, 0);
});
