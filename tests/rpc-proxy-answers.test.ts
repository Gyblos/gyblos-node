import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_LIMITS as LIMIT,
} from '@gyblos/config/rpc-proxy';

import { fixture, single, url } from './support/rpc-proxy-fixture';

void test('a streamed body is cut off at the size limit before the rest is read', async () => {
  const { app, calls, token } = fixture();
  const piece = new Uint8Array(64 * 1024);
  const ceiling = 16 * 1024 * 1024;
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= ceiling) {
        controller.close();
        return;
      }
      pulled += piece.byteLength;
      controller.enqueue(piece);
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await token()}`,
      'cf-connecting-ip': '203.0.113.5',
    },
    body: stream,
    duplex: 'half',
  };
  const response = await app().fetch(new Request(url, init));
  assert.equal(response.status, 413);
  assert.ok(
    pulled <= LIMIT.maxBodyBytes + 4 * piece.byteLength,
    `read ${pulled} bytes before refusing`,
  );
  assert.equal(calls.length, 0);
});

void test('a body that repeats an object key is refused before any provider call', async () => {
  const { app, calls, call, token } = fixture();
  const response = await app().fetch(
    call(undefined, {
      auth: await token(),
      text: '{"jsonrpc":"2.0","id":1,"method":"getProgramAccounts","method":"getSlot"}',
    }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: CODE.INVALID });
  assert.equal(calls.length, 0);
});

void test('a repeated key inside params is refused, and an escaped quote in a key is not a repeat', async () => {
  const { app, calls, call, token } = fixture();
  const repeated = await app().fetch(
    call(undefined, {
      auth: await token(),
      text: '{"jsonrpc":"2.0","id":1,"method":"getSlot","params":[{"commitment":"a","commitment":"b"}]}',
    }),
  );
  assert.equal(repeated.status, 400);
  assert.equal(calls.length, 0);
  const escaped = await app().fetch(
    call(undefined, {
      auth: await token(),
      text: '{"jsonrpc":"2.0","id":"a\\"b","method":"getSlot","params":[{"k\\"x":1,"k\\"y":2}]}',
    }),
  );
  assert.equal(escaped.status, 200);
  assert.equal(calls.length, 1);
});

void test('a provider answer is returned byte for byte, with its own 2xx status', async () => {
  const bytes = new TextEncoder().encode(
    '﻿{"jsonrpc":"2.0","id":7,"result":1}',
  );
  const { app, call, token } = fixture({
    upstream: async () =>
      new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const response = await app().fetch(
    call(single('getSlot'), { auth: await token() }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

void test('a provider answer over the response limit is refused as unavailable', async () => {
  const { app, call, token } = fixture({
    upstream: async () =>
      new Response('x'.repeat(LIMIT.maxResponseBytes + 1), { status: 200 }),
  });
  const response = await app().fetch(
    call(single('getSlot'), { auth: await token() }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: CODE.UPSTREAM_UNAVAILABLE,
  });
});

void test('a genesis hash that is not mainnet is not memoized', async () => {
  let upstreamCalls = 0;
  const { app, call, token } = fixture({
    upstream: async () => {
      upstreamCalls += 1;
      return new Response(
        '{"jsonrpc":"2.0","id":1,"result":"WrongGenesis1111111111111111111111111111111"}',
        { status: 200 },
      );
    },
  });
  const proxy = app();
  await proxy.fetch(call(single('getGenesisHash', 1), { auth: await token() }));
  await proxy.fetch(call(single('getGenesisHash', 2), { auth: await token() }));
  assert.equal(upstreamCalls, 2);
});

void test('a genesis answer whose id differs from the request is not memoized', async () => {
  let upstreamCalls = 0;
  const { app, call, token } = fixture({
    upstream: async () => {
      upstreamCalls += 1;
      return new Response(
        '{"jsonrpc":"2.0","id":99,"result":"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"}',
        { status: 200 },
      );
    },
  });
  const proxy = app();
  await proxy.fetch(call(single('getGenesisHash', 1), { auth: await token() }));
  await proxy.fetch(call(single('getGenesisHash', 2), { auth: await token() }));
  assert.equal(upstreamCalls, 2);
});

void test('a provider answer that is not HTTP 200 is refused as unavailable', async () => {
  const { app, call, token } = fixture({
    upstream: async () => new Response(null, { status: 204 }),
  });
  const response = await app().fetch(
    call(single('getSlot'), { auth: await token() }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: CODE.UPSTREAM_UNAVAILABLE,
  });
});

void test('a request body that fails while it is read is refused as invalid', async () => {
  const { app, calls, token } = fixture();
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error('client went away'));
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await token()}`,
      'cf-connecting-ip': '203.0.113.5',
    },
    body: stream,
    duplex: 'half',
  };
  const response = await app().fetch(new Request(url, init));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: CODE.INVALID });
  assert.equal(calls.length, 0);
});
